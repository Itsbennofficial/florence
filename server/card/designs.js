"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFile } = require("node:child_process");
const { db, tx } = require("../db");
const { config } = require("../config");
const model = require("./model");

/**
 * Card designs and the photos customers put in them.
 *
 * A design is addressed by an opaque token held in a cookie, not by a
 * guessable id, so a draft is reachable only by the person who started it.
 * Uploads live outside the docroot and are served through a token route.
 */

fs.mkdirSync(config.uploadsDir, { recursive: true });

const MAGICK = process.env.MAGICK_BIN || "/usr/bin/magick";

function newToken() {
  return crypto.randomBytes(24).toString("base64url");
}

/* --- Designs -------------------------------------------------------------- */

const insDesign = db.prepare(`
  INSERT INTO card_designs (token, template_id, doc) VALUES (?, ?, ?)`);
const selByToken = db.prepare(`
  SELECT d.id, d.token, d.doc, d.status, d.updated_at, d.share_token, d.signing_open,
         t.slug AS template_slug
  FROM card_designs d JOIN card_templates t ON t.id = d.template_id
  WHERE d.token = ?`);
const updDoc = db.prepare(`
  UPDATE card_designs SET doc = ?, updated_at = datetime('now')
  WHERE id = ? AND status = 'draft'`);
const updStatus = db.prepare(`
  UPDATE card_designs SET status = ?, updated_at = datetime('now')  WHERE id = ?`);

/** Start a design for a template, seeded with an empty document. */
function create(template) {
  const token = newToken();
  insDesign.run(token, template.id, JSON.stringify(model.emptyDoc(template)));
  return load(token);
}

/**
 * Start a fresh draft from a design that has already been ordered.
 *
 * The document is copied, not shared: a submitted design is the record of what
 * someone bought and must not change because they reordered it and tweaked a
 * word. Photo uploads are referenced by token from inside the document, so the
 * copy keeps working without duplicating any files.
 */
function copyFrom(source, template) {
  const token = newToken();
  insDesign.run(token, template.id, JSON.stringify(source.doc));
  return load(token);
}

/** Load by token. Returns null if unknown. The doc is parsed but not revalidated. */
function load(token) {
  if (!token) return null;
  const row = selByToken.get(token);
  if (!row) return null;
  let doc;
  try {
    doc = JSON.parse(row.doc);
  } catch {
    doc = null;
  }
  return { ...row, doc };
}

/**
 * Validate a document against its template and store it.
 * Throws model.DesignError on anything unusable; returns the warnings the
 * customer should see.
 */
function save(design, template, input) {
  const { doc, warnings } = model.normalizeDoc(input, template);
  const changed = updDoc.run(JSON.stringify(doc), design.id).changes;
  if (!changed) {
    // A submitted design is a record of what someone ordered; it does not
    // change afterwards.
    throw new model.DesignError("this design has already been submitted", "status");
  }
  return { doc, warnings };
}

function markSubmitted(design) {
  updStatus.run("submitted", design.id);
}

/* --- Uploads -------------------------------------------------------------- */

const insUpload = db.prepare(`
  INSERT INTO card_uploads (token, design_id, filename, mime, bytes, width, height)
  VALUES (?, ?, ?, ?, ?, ?, ?)`);
const selUpload = db.prepare("SELECT * FROM card_uploads WHERE token = ?");
const selUploadsForDesign = db.prepare(
  "SELECT * FROM card_uploads WHERE design_id = ? ORDER BY created_at");

/**
 * Sniff the format from the leading bytes. The Content-Type header is
 * attacker-controlled, so it is a hint, not evidence: a .php named .jpg with a
 * text/plain header must not reach the converter on the strength of its label.
 */
function sniff(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (buf.subarray(0, 4).toString("ascii") === "RIFF" &&
      buf.subarray(8, 12).toString("ascii") === "WEBP") {
    return "image/webp";
  }
  return null;
}

function magick(args) {
  return new Promise((resolve, reject) => {
    execFile(MAGICK, args, { timeout: 30_000, maxBuffer: 4 << 20 }, (err, stdout, stderr) => {
      if (err) {
        err.message = `magick failed: ${err.message}\n${String(stderr).slice(0, 300)}`;
        reject(err);
        return;
      }
      resolve(String(stdout).trim());
    });
  });
}

class UploadError extends Error {
  constructor(message) {
    super(message);
    this.name = "UploadError";
  }
}

/**
 * Accept a customer photo: sniff it, re-encode it, and record it.
 *
 * Re-encoding is the point. It strips EXIF (which carries GPS and camera
 * serials the customer did not mean to send us, and which we would otherwise
 * embed in a printed card), applies the orientation tag so the photo is not
 * printed sideways, and guarantees the bytes we later hand a renderer are a
 * real image produced by our own converter rather than whatever was uploaded.
 */
async function addUpload(buf, { designId = null, filename = "photo" } = {}) {
  const limits = model.kit.upload;
  if (!buf || !buf.length) throw new UploadError("no image received");
  if (buf.length > limits.max_bytes) {
    throw new UploadError(
      `image is larger than ${Math.round(limits.max_bytes / 1024 / 1024)}MB`);
  }
  const mime = sniff(buf);
  if (!mime || !limits.accept.includes(mime)) {
    throw new UploadError("that file is not a JPEG, PNG or WebP image");
  }

  const token = newToken();
  const tmp = path.join(config.uploadsDir, `.tmp-${token}`);
  const outName = `${token}.webp`;
  const outPath = path.join(config.uploadsDir, outName);

  fs.writeFileSync(tmp, buf);
  try {
    // 2400px is comfortably above what a card zone needs at 300dpi (a
    // full-bleed A6 photo is ~1240px wide) with room for panning and zooming.
    await magick([tmp, "-auto-orient", "-strip", "-resize", "2400x2400>",
                  "-quality", "88", outPath]);
    const dims = await magick([outPath, "-format", "%w %h", "info:"]);
    const [w, h] = dims.split(/\s+/).map(Number);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1) {
      throw new UploadError("could not read that image");
    }

    const stat = fs.statSync(outPath);
    insUpload.run(token, designId, outName, "image/webp", stat.size, w, h);

    return {
      token,
      width: w,
      height: h,
      bytes: stat.size,
      // Surfaced so the editor can warn before it reaches print, rather than
      // letting someone order a card built from a thumbnail.
      low_resolution: Math.min(w, h) < limits.min_px,
      min_px: limits.min_px,
    };
  } catch (err) {
    fs.rmSync(outPath, { force: true });
    throw err;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function getUpload(token) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(String(token || ""))) return null;
  return selUpload.get(token) || null;
}

function uploadsForDesign(designId) {
  return designId ? selUploadsForDesign.all(designId) : [];
}

/** Every upload a document actually references, for a render. */
function uploadsForDoc(doc) {
  const tokens = new Set();
  for (const items of Object.values(doc?.pages || {})) {
    for (const item of items) if (item.kind === "photo" && item.upload) tokens.add(item.upload);
  }
  return [...tokens].map(getUpload).filter(Boolean);
}

/** Absolute path of an upload's file, confined to the uploads directory. */
function uploadPath(upload) {
  const full = path.resolve(config.uploadsDir, upload.filename);
  if (!full.startsWith(config.uploadsDir + path.sep)) return null;
  return fs.existsSync(full) ? full : null;
}

module.exports = {
  create, copyFrom, load, save, markSubmitted,
  addUpload, getUpload, uploadsForDesign, uploadsForDoc, uploadPath,
  sniff, UploadError,
};
