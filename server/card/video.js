"use strict";

/**
 * Video message cards.
 *
 * The customer uploads a short clip from the editor. It is checked with
 * ffprobe, transcoded by a queue job with ffmpeg (720p H.264 + AAC, faststart,
 * plus a poster frame), and stored in data/video by opaque token. A QR code
 * printed on the back of the card points at /v/<token>, a public page that
 * plays it. The QR is drawn by the same renderer as the rest of the card, so
 * it is in the preview the customer approves and in the print file alike.
 *
 * ffmpeg and qrencode are system binaries, like Chrome and ImageMagick: the
 * established pattern here rather than an npm one.
 */

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFile } = require("node:child_process");

const { db } = require("../db");
const { config } = require("../config");

const DIR = path.join(config.dataDir, "video");
const FFMPEG = process.env.FFMPEG_BIN || "/usr/bin/ffmpeg";
const FFPROBE = process.env.FFPROBE_BIN || "/usr/bin/ffprobe";
const QRENCODE = process.env.QRENCODE_BIN || "/usr/bin/qrencode";

const LIMITS = {
  max_bytes: 100 * 1024 * 1024,
  max_seconds: 60,
  accept: ["video/mp4", "video/quicktime", "video/webm", "video/x-matroska", "video/3gpp"],
};

class VideoError extends Error {
  constructor(message, field) {
    super(message);
    this.name = "VideoError";
    this.field = field;
  }
}

function run(bin, args, { timeout = 10 * 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, maxBuffer: 16 << 20 }, (err, stdout, stderr) => {
      if (err) {
        err.message = `${path.basename(bin)} failed: ${err.message}\n${String(stderr).slice(-400)}`;
        reject(err);
        return;
      }
      resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

const insVideo = db.prepare(`
  INSERT INTO card_videos (token, design_id, filename, status, duration_s, width, height, bytes, qr_svg)
  VALUES (?, ?, ?, 'processing', ?, ?, ?, ?, ?)`);
const selByToken = db.prepare("SELECT * FROM card_videos WHERE token = ?");
const selById = db.prepare("SELECT * FROM card_videos WHERE id = ?");
const selForDesign = db.prepare(`
  SELECT * FROM card_videos WHERE design_id = ? AND status <> 'failed'
  ORDER BY id DESC LIMIT 1`);
const selLatestForDesign = db.prepare(`
  SELECT * FROM card_videos WHERE design_id = ? ORDER BY id DESC LIMIT 1`);
const updStatus = db.prepare(`
  UPDATE card_videos SET status = ?, error = ?, width = COALESCE(?, width),
         height = COALESCE(?, height), bytes = COALESCE(?, bytes), updated_at = datetime('now')
  WHERE id = ?`);
const delVideo = db.prepare("DELETE FROM card_videos WHERE id = ?");
const bumpViews = db.prepare("UPDATE card_videos SET views = views + 1 WHERE id = ?");

function paths(token) {
  return {
    src: path.join(DIR, `${token}.src`),
    mp4: path.join(DIR, `${token}.mp4`),
    poster: path.join(DIR, `${token}.jpg`),
  };
}

function publicUrl(token) {
  return `${config.siteOrigin}/v/${token}`;
}

/** The QR as an SVG string, from qrencode. Sync: it is a few milliseconds. */
function qrSvg(url) {
  const { execFileSync } = require("node:child_process");
  const svg = execFileSync(QRENCODE, ["-t", "SVG", "-m", "0", "-s", "4", "-l", "M", "-o", "-", url],
    { timeout: 10_000 }).toString("utf8");
  // qrencode emits an XML prologue and fixed pixel sizes; the renderer sizes
  // it in mm, so strip the width/height and keep the viewBox.
  return svg.replace(/^<\?xml[^>]*>\s*/, "").replace(/^<!DOCTYPE[^>]*>\s*/, "")
    .replace(/ width="[^"]*"/, "").replace(/ height="[^"]*"/, "");
}

function qrDataUri(row) {
  if (!row || !row.qr_svg) return null;
  return "data:image/svg+xml;base64," + Buffer.from(row.qr_svg, "utf8").toString("base64");
}

/** What ffprobe says about a file: duration, size and whether it has video at all. */
async function probe(file) {
  const { stdout } = await run(FFPROBE, [
    "-v", "error", "-print_format", "json", "-show_format", "-show_streams", file,
  ], { timeout: 60_000 });
  const info = JSON.parse(stdout);
  const v = (info.streams || []).find((s) => s.codec_type === "video");
  if (!v) throw new VideoError("That file has no video in it.", "file");
  const duration = Number(info.format?.duration || v.duration || 0);
  // Rotation lives in a side-data tag on phones; the transcode applies it,
  // so swap the reported dimensions to match what will come out.
  const rot = Math.abs(Number(v.side_data_list?.find((d) => d.rotation != null)?.rotation
    || v.tags?.rotate || 0)) % 180;
  const [w, h] = rot === 90 ? [v.height, v.width] : [v.width, v.height];
  return { duration, width: Number(w), height: Number(h), format: info.format?.format_name || "" };
}

/**
 * Accept an upload already written to `tmp`, check it, and queue the transcode.
 * Returns the row; the caller serves its status while the job runs.
 */
async function accept(tmp, { designId, filename = "video", enqueue }) {
  fs.mkdirSync(DIR, { recursive: true });
  const stat = fs.statSync(tmp);
  if (!stat.size) throw new VideoError("No video received.", "file");
  if (stat.size > LIMITS.max_bytes) {
    throw new VideoError(`Videos must be under ${LIMITS.max_bytes / 1024 / 1024}MB.`, "file");
  }
  let meta;
  try {
    meta = await probe(tmp);
  } catch (err) {
    if (err.name === "VideoError") throw err;
    throw new VideoError("That file could not be read as a video.", "file");
  }
  if (meta.duration > LIMITS.max_seconds + 1) {
    throw new VideoError(
      `Keep it under ${LIMITS.max_seconds} seconds — this one is ${Math.round(meta.duration)}s.`, "duration");
  }

  // One video per design: a new upload replaces the old one, files and all.
  const previous = selLatestForDesign.get(designId);
  if (previous) remove(previous);

  const token = crypto.randomBytes(18).toString("base64url");
  const p = paths(token);
  fs.renameSync(tmp, p.src);
  insVideo.run(token, designId, String(filename).slice(0, 120), meta.duration,
               meta.width, meta.height, stat.size, qrSvg(publicUrl(token)));
  const row = selByToken.get(token);
  // Keyed by token, not row id: SQLite reuses a deleted row's id, and the
  // queue's dedupe key would then silently drop the job for a replacement.
  enqueue("video", { videoId: row.id }, { key: `video:${row.token}`, maxAttempts: 2 });
  return row;
}

/** The queue job: transcode to a small mp4 and cut a poster. Safe to re-run. */
async function transcode(videoId) {
  const row = selById.get(videoId);
  if (!row) return { skipped: "gone" };
  if (row.status === "ready") return { skipped: "already done" };
  const p = paths(row.token);
  if (!fs.existsSync(p.src)) {
    updStatus.run("failed", "source file missing", null, null, null, row.id);
    return { failed: true };
  }
  try {
    await run(FFMPEG, [
      "-y", "-i", p.src,
      "-t", String(LIMITS.max_seconds),
      // Fit inside 1280x720 either way up, even dimensions for H.264.
      "-vf", "scale='min(1280,iw)':'min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "24", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "128k", "-ac", "2",
      "-movflags", "+faststart", "-map_metadata", "-1",
      p.mp4,
    ]);
    await run(FFMPEG, [
      "-y", "-ss", String(Math.min(0.5, Math.max(0, (row.duration_s || 1) / 3))), "-i", p.mp4,
      "-frames:v", "1", "-vf", "scale='min(960,iw)':-2", "-q:v", "4", p.poster,
    ], { timeout: 60_000 });
    const { width, height } = await probe(p.mp4);
    const bytes = fs.statSync(p.mp4).size;
    updStatus.run("ready", "", width, height, bytes, row.id);
    fs.rmSync(p.src, { force: true });
    return { ready: true, bytes };
  } catch (err) {
    updStatus.run("failed", String(err.message).slice(0, 300), null, null, null, row.id);
    fs.rmSync(p.mp4, { force: true });
    fs.rmSync(p.poster, { force: true });
    throw err;
  }
}

function forDesign(designId) {
  return selForDesign.get(designId) || null;
}

function byToken(token) {
  if (!token || !/^[A-Za-z0-9_-]{16,64}$/.test(String(token))) return null;
  return selByToken.get(token) || null;
}

function remove(row) {
  const p = paths(row.token);
  for (const f of Object.values(p)) fs.rmSync(f, { force: true });
  delVideo.run(row.id);
}

function filePath(row, kind) {
  const p = paths(row.token);
  return kind === "poster" ? p.poster : p.mp4;
}

function countView(row) {
  bumpViews.run(row.id);
}

/** What the renderer and the editor need to draw the QR block. */
function renderInfo(row) {
  if (!row) return null;
  return {
    token: row.token,
    status: row.status,
    qr: qrDataUri(row),
    url: publicUrl(row.token),
  };
}

module.exports = {
  LIMITS, VideoError, accept, transcode, forDesign, byToken, remove, filePath, countView,
  renderInfo, publicUrl, DIR,
};
