"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFile } = require("node:child_process");
const { config } = require("../config");
const render = require("./render");

/**
 * Rasterise a card: the preview image the customer approves and the print PDF
 * the printer receives, both from the same HTML that render.js produces.
 *
 * Chrome does the rasterising because it is already on the box and because it
 * is the engine whose layout the customer saw. Handing the print job to a
 * different layout engine would reintroduce exactly the drift this design
 * exists to avoid.
 */

const CHROME = process.env.CHROME_BIN || "/usr/bin/google-chrome";
const MAGICK = process.env.MAGICK_BIN || "/usr/bin/magick";
const RENDER_TIMEOUT_MS = 60_000;

/* --- Fonts ---------------------------------------------------------------- */

// Faces are inlined as data: URIs. A print render runs from a file:// page with
// no server in front of it, so a /fonts/... URL would silently fall back to a
// default face and change every line's metrics.
const FONT_FILES = [
  { family: "Oswald", weight: "200 700", file: "oswald-latin.woff2" },
  { family: "Cabin",  weight: "400 700", file: "cabin-latin.woff2" },
  { family: "Caveat", weight: "400 700", file: "caveat-latin.woff2" },
];

let fontCssCache = null;

function fontCss() {
  if (fontCssCache) return fontCssCache;
  const parts = [];
  for (const f of FONT_FILES) {
    const full = path.join(config.publicDir, "fonts", f.file);
    const b64 = fs.readFileSync(full).toString("base64");
    parts.push(
      `@font-face{font-family:"${f.family}";font-style:normal;` +
      `font-weight:${f.weight};font-display:block;` +
      `src:url(data:font/woff2;base64,${b64}) format("woff2")}`
    );
  }
  fontCssCache = parts.join("\n");
  return fontCssCache;
}

/* --- Upload resolution ---------------------------------------------------- */

/**
 * Uploads live outside the docroot. For a local render, point Chrome straight
 * at the file so nothing depends on the HTTP server being up mid-render.
 */
function fileUploadResolver(uploads) {
  const byToken = new Map(uploads.map((u) => [u.token, u]));
  return (token) => {
    const u = byToken.get(token);
    if (!u) return null;
    const full = path.join(config.uploadsDir, u.filename);
    if (!fs.existsSync(full)) return null;
    return "file://" + full;
  };
}

/**
 * Stickers inlined as data URIs, so a print render from file:// is entirely
 * self-contained. Cached: the set is small, fixed, and read on every render.
 */
const stickerCache = new Map();

const artCache = new Map();

/**
 * Page artwork for a local render, inlined as a data URI.
 *
 * The stored value is the public path (/img/card-art/<slug>/front.svg). From
 * file:// that resolves to nothing and the artwork silently vanishes from the
 * print — the same failure the fonts and the stickers had. Confined to the
 * card-art directory: the path comes from the database, but it is still a
 * path being joined onto a directory.
 */
function inlineArtResolver(src) {
  if (!src) return null;
  if (artCache.has(src)) return artCache.get(src);
  const dir = path.join(config.publicDir, "img", "card-art");
  const rel = String(src).replace(/^\/img\/card-art\//, "");
  const full = path.resolve(dir, rel);
  if (!full.startsWith(dir + path.sep) || !full.endsWith(".svg") || !fs.existsSync(full)) {
    artCache.set(src, null);
    return null;
  }
  const url = "data:image/svg+xml;base64," + fs.readFileSync(full).toString("base64");
  artCache.set(src, url);
  return url;
}

function inlineStickerResolver(id) {
  if (stickerCache.has(id)) return stickerCache.get(id);
  // Ids are validated against the kit before they ever reach here, but resolve
  // and confine the path anyway rather than trusting that on the print path.
  const dir = path.join(config.publicDir, "img", "stickers");
  const full = path.resolve(dir, `${id}.svg`);
  if (!full.startsWith(dir + path.sep) || !fs.existsSync(full)) {
    stickerCache.set(id, null);
    return null;
  }
  const url = "data:image/svg+xml;base64," + fs.readFileSync(full).toString("base64");
  stickerCache.set(id, url);
  return url;
}

/** For a browser preview, go through the token route instead. */
function httpUploadResolver(uploads) {
  const byToken = new Map(uploads.map((u) => [u.token, u]));
  return (token) => (byToken.has(token) ? `/cards/upload/${token}` : null);
}

/* --- Chrome --------------------------------------------------------------- */

function runChrome(args) {
  return new Promise((resolve, reject) => {
    execFile(CHROME, args, { timeout: RENDER_TIMEOUT_MS, maxBuffer: 8 << 20 },
      (err, stdout, stderr) => {
        if (err) {
          err.message = `chrome failed: ${err.message}\n${String(stderr).slice(0, 400)}`;
          reject(err);
          return;
        }
        resolve({ stdout, stderr });
      });
  });
}

/**
 * Chrome's arguments for one render.
 *
 * Each render gets its own throwaway profile inside the temp directory, so two
 * renders can never contend for the default profile's lock. Renders do run
 * concurrently — the web process and a manual drain can both be working — and
 * a shared profile is the documented way for a second Chrome to hand its work
 * to the first and exit without writing anything.
 */
function baseArgs(dir) {
  return [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--hide-scrollbars",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    // The page is a local file we just wrote; it must not reach the network.
    "--disable-background-networking",
    `--user-data-dir=${path.join(dir, "profile")}`,
  ];
}

function noOutput(what, run) {
  const stderr = String(run?.stderr || "").trim().split("\n").slice(-4).join(" | ");
  return `chrome produced no ${what}${stderr ? `: ${stderr}` : " and said nothing"}`;
}

function tempDir() {
  const dir = path.join(os.tmpdir(), `florence-card-${crypto.randomBytes(6).toString("hex")}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/* --- Public API ----------------------------------------------------------- */

/**
 * Print-ready PDF at true size, with bleed on every side.
 * `target` is the ordered trim, so a Large card prints larger rather than a
 * Standard card scaled up by the printer.
 */
async function toPdf(template, doc, { uploads = [], target = null, pages = null, video = null } = {}) {
  const dir = tempDir();
  try {
    const htmlPath = path.join(dir, "card.html");
    const pdfPath = path.join(dir, "card.pdf");
    fs.writeFileSync(htmlPath, render.renderDocument(template, doc, {
      resolveUpload: fileUploadResolver(uploads),
      resolveSticker: inlineStickerResolver,
      resolveArt: inlineArtResolver,
      target, pages, mode: "print", fontCss: fontCss(), video,
    }));

    const run = await runChrome([
      ...baseArgs(dir),
      "--print-to-pdf-no-header",
      `--print-to-pdf=${pdfPath}`,
      // Chrome needs a moment to apply @font-face from a data: URI before it
      // lays out; without this the first render can measure fallback metrics.
      "--virtual-time-budget=4000",
      "file://" + htmlPath,
    ]);

    // Chrome can exit 0 having written nothing. Its stderr is then the only
    // evidence of why, so it travels with the error rather than being dropped.
    if (!fs.existsSync(pdfPath)) throw new Error(noOutput("pdf", run));
    return fs.readFileSync(pdfPath);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Flat preview PNG of one page (or all of them side by side).
 * This is what the customer approves, so it comes from the same renderer as
 * the print file rather than from the editor's own canvas.
 */
async function toPng(template, doc, {
  uploads = [], target = null, pages = null, dpr = 2, gap_mm = 6, video = null,
} = {}) {
  const dir = tempDir();
  try {
    const htmlPath = path.join(dir, "card.html");
    const pngPath = path.join(dir, "card.png");
    fs.writeFileSync(htmlPath, render.renderDocument(template, doc, {
      resolveUpload: fileUploadResolver(uploads),
      resolveSticker: inlineStickerResolver,
      resolveArt: inlineArtResolver,
      target, pages, mode: "preview", fontCss: fontCss(), gap_mm, video,
    }));

    // CSS px per mm is fixed at 96dpi, so the window can be sized from the
    // millimetre geometry exactly; dpr then multiplies the device pixels.
    const k = render.scaleFor(template, target);
    const count = pages ? pages.length : template.pages.length;
    const pxPerMm = 96 / render.MM_PER_IN;
    const wMm = template.width_mm * k;
    const hMm = template.height_mm * k;
    const width = Math.ceil((wMm * count + gap_mm * (count + 1)) * pxPerMm);
    const height = Math.ceil((hMm + gap_mm * 2) * pxPerMm);

    // New headless keeps ~90px of a window's height for browser chrome it
    // never draws and clamps the width to 500, so --screenshot at the exact
    // size returned a viewport 15% shorter than the card and cut its bottom
    // off. Render into a window with room to spare, then crop to the geometry
    // computed above: the page is anchored top-left with no body margin, so
    // the crop origin is exact.
    const rawPath = path.join(dir, "card-raw.png");
    const run = await runChrome([
      ...baseArgs(dir),
      `--screenshot=${rawPath}`,
      `--window-size=${Math.max(width, 500) + 40},${height + 160}`,
      `--force-device-scale-factor=${dpr}`,
      "--virtual-time-budget=4000",
      "file://" + htmlPath,
    ]);
    if (!fs.existsSync(rawPath)) throw new Error(noOutput("png", run));

    await new Promise((resolve, reject) => {
      execFile(MAGICK, [rawPath, "-crop", `${width * dpr}x${height * dpr}+0+0`, "+repage", pngPath],
        { timeout: 30_000 }, (err, stdout, stderr) => {
          if (err) {
            err.message = `magick failed: ${err.message}\n${String(stderr).slice(0, 300)}`;
            reject(err);
          } else resolve();
        });
    });
    return fs.readFileSync(pngPath);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = {
  toPdf, toPng, fontCss, fileUploadResolver, httpUploadResolver, inlineStickerResolver,
  inlineArtResolver,
};
