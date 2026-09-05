"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { config } = require("../config");
const { html, raw, toString } = require("../render");
const model = require("./model");

/**
 * Canonical card renderer: template + design document -> HTML.
 *
 * There is exactly one renderer because the customer must approve what will
 * actually print. The preview image, the print PDF and the editor canvas all
 * describe geometry the same way — absolute positions in millimetres, which CSS
 * supports natively — so at 300dpi Chrome lays out the same page it showed on
 * screen rather than an approximation of it.
 *
 * Callers supply `resolveUpload(token) -> url` and `resolveSticker(id) -> url`
 * so the same markup can point at file:// paths or inlined data for a local
 * print render, or at HTTP routes for a browser preview, without this module
 * knowing or caring which. Nothing here emits a bare absolute path: a print
 * render runs from file:// with no server in front of it, where an absolute
 * URL resolves to nothing and the asset silently disappears.
 */

const MM_PER_IN = 25.4;

/** Points to millimetres. Font sizes are authored in pt, laid out in mm. */
function ptToMm(pt) {
  return (pt / 72) * MM_PER_IN;
}

/**
 * Uniform scale from the template's reference trim to an ordered trim, plus a
 * guard: scaling a portrait layout onto a square card would silently distort
 * every zone, so a materially different aspect ratio is refused rather than
 * printed wrong.
 */
function scaleFor(template, target) {
  if (!target) return 1;
  const refRatio = template.width_mm / template.height_mm;
  const outRatio = target.width_mm / target.height_mm;
  if (Math.abs(refRatio - outRatio) / refRatio > 0.02) {
    throw new Error(
      `card size ${target.width_mm}x${target.height_mm}mm does not match the ` +
      `${template.width_mm}x${template.height_mm}mm layout aspect ratio`
    );
  }
  return target.width_mm / template.width_mm;
}

function entriesOn(doc, pageSlug) {
  return (doc.pages && doc.pages[pageSlug]) || [];
}

function itemsByZone(doc, pageSlug) {
  const out = new Map();
  for (const item of entriesOn(doc, pageSlug)) {
    if (!model.isElement(item)) out.set(item.zone, item);
  }
  return out;
}

/**
 * Free elements with something in them, back to front. `z` decides the order,
 * not array position.
 *
 * An empty box is kept in the document so it does not vanish while someone is
 * still working, and dropped here so it never reaches a preview or a print
 * file as a blank rectangle.
 */
function elementsOn(doc, pageSlug) {
  return entriesOn(doc, pageSlug)
    .filter((e) => model.isElement(e) && hasContent(e))
    .slice()
    .sort((a, b) => (a.z || 0) - (b.z || 0));
}

function hasContent(element) {
  if (element.kind === "text") return Boolean(element.text);
  if (element.kind === "photo") return Boolean(element.upload);
  return Boolean(element.sticker);
}

/* --- Zone contents -------------------------------------------------------- */

function renderText(item, zone, k) {
  const style = [
    `font-family:${model.fontStack(item.font)}`,
    `font-size:${(ptToMm(item.size_pt) * k).toFixed(3)}mm`,
    `line-height:1.25`,
    `color:${model.colorHex(item.color)}`,
    `text-align:${item.align}`,
  ].join(";");
  // Preserve the customer's line breaks; the escaping in `html` handles the rest.
  return html`<div class="cz-item--text" style="${raw(style)}">${raw(
    model.cleanText(item.text).split("\n").map((line) =>
      line ? escapeHtml(line) : "&nbsp;"
    ).join("<br>")
  )}</div>`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

function renderPhoto(item, zone, resolveUpload) {
  const url = resolveUpload(item.upload);
  if (!url) return html``;
  // Pan and zoom are expressed as a scale plus an offset in fractions of the
  // zone, so they mean the same thing at screen size and at 300dpi.
  const style = [
    `transform:translate(${(item.offset_x * 50).toFixed(3)}%,${(item.offset_y * 50).toFixed(3)}%) scale(${item.scale})`,
  ].join(";");
  return html`<img class="cz-item--photo" src="${url}" alt="" style="${raw(style)}">`;
}

function renderSticker(item, resolveSticker, { transform = true } = {}) {
  const url = resolveSticker(item.sticker);
  if (!url) return html``;
  // A slot sticker carries its own rotation and scale. A free element is
  // rotated and sized by its wrapper, so applying them again here would
  // compound the rotation and shrink the image inside its own box.
  const style = transform
    ? `transform:rotate(${item.rotation}deg) scale(${item.scale})`
    : "";
  return html`<img class="cz-item--sticker" src="${url}" alt=""
    style="${raw(style)}">`;
}

/* --- Free elements -------------------------------------------------------- */

/**
 * One free element: its own box, its own rotation, its own place in the stack.
 *
 * Geometry is in millimetres exactly as a zone's is, so an element behaves the
 * same way on screen and at 300dpi — and an element deliberately hanging off
 * the trim is clipped by the page, which is what produces a full bleed.
 */
function renderElement(element, { k, resolveUpload, resolveSticker }) {
  const style = [
    `left:${(element.x_mm * k).toFixed(3)}mm`,
    `top:${(element.y_mm * k).toFixed(3)}mm`,
    `width:${(element.w_mm * k).toFixed(3)}mm`,
    `height:${(element.h_mm * k).toFixed(3)}mm`,
    `z-index:${element.z || 0}`,
  ];
  if (element.rotation) style.push(`transform:rotate(${element.rotation}deg)`);

  // The content sits in an inner box that does the clipping, and the outer box
  // carries the position and the rotation. The editor needs that split so its
  // resize handles — which hang outside the element — are not clipped away by
  // the element's own overflow; and because the editor and the print renderer
  // must produce the *same* structure to be styled by the same file, the split
  // lives here too rather than only in the editor.
  return html`<div class="card-el ce-${element.kind}" style="${raw(style.join(";"))}">
    <div class="card-el__body">
      ${element.kind === "text" ? renderText(element, null, k) : ""}
      ${element.kind === "photo" ? renderPhoto(element, null, resolveUpload) : ""}
      ${element.kind === "sticker"
        ? renderSticker(element, resolveSticker, { transform: false })
        : ""}
    </div>
  </div>`;
}

/** Default: the browser-served path, correct for the editor and HTTP previews. */
function httpStickerResolver(id) {
  return `/img/stickers/${id}.svg`;
}

/* --- Pages ---------------------------------------------------------------- */

/**
 * One card page as a positioned block. `mode` is "print" or "preview":
 * preview keeps a hairline edge so a white card is visible against white,
 * print draws nothing but the artwork.
 */
function renderPage(template, page, doc, {
  k = 1, resolveUpload, resolveSticker = httpStickerResolver, mode = "preview",
} = {}) {
  const items = itemsByZone(doc, page.slug);
  const elements = elementsOn(doc, page.slug);
  const w = (template.width_mm * k).toFixed(3);
  const h = (template.height_mm * k).toFixed(3);
  // The customer's chosen paper wins; failing that the template's own colour.
  const background = model.paperHex(doc.backgrounds && doc.backgrounds[page.slug])
    || page.background_color;

  return html`<div class="card-page ${mode === "print" ? "is-print" : ""}"
    data-page="${page.slug}"
    style="${raw(`width:${w}mm;height:${h}mm;background:${background}`)}">
    ${page.zones.map((zone) => {
      const item = items.get(zone.id);
      if (!item) return "";
      const zs = [
        `left:${(zone.x_mm * k).toFixed(3)}mm`,
        `top:${(zone.y_mm * k).toFixed(3)}mm`,
        `width:${(zone.w_mm * k).toFixed(3)}mm`,
        `height:${(zone.h_mm * k).toFixed(3)}mm`,
      ];
      if (zone.rotation) zs.push(`transform:rotate(${zone.rotation}deg)`);
      return html`<div class="card-zone cz-${zone.kind}" style="${raw(zs.join(";"))}">
        ${item.kind === "text" ? renderText(item, zone, k) : ""}
        ${item.kind === "photo" ? renderPhoto(item, zone, resolveUpload) : ""}
        ${item.kind === "sticker" ? renderSticker(item, resolveSticker) : ""}
      </div>`;
    })}
    ${elements.map((element) => renderElement(element, { k, resolveUpload, resolveSticker }))}
  </div>`;
}

/**
 * The stylesheet the rendered pages depend on, read from the same file the
 * editor links. One copy, so the preview and the print cannot drift from what
 * the customer was shown while designing.
 */
const CARD_CSS_PATH = path.join(config.publicDir, "styles", "card.css");
let cardCssCache = null;

function pageCss() {
  if (cardCssCache === null || config.env !== "production") {
    cardCssCache = fs.readFileSync(CARD_CSS_PATH, "utf8");
  }
  return cardCssCache;
}

/**
 * A standalone document for rasterising. `pages` defaults to every page.
 *
 * For print, @page is set to the exact trim plus bleed on every side and all
 * margins are zero, so Chrome's PDF is the card at true size rather than a
 * card floating on a letter sheet.
 */
function renderDocument(template, doc, {
  resolveUpload = () => null,
  resolveSticker = httpStickerResolver,
  target = null,
  mode = "preview",
  pages = null,
  fontCss = "",
  gap_mm = 6,
} = {}) {
  const k = scaleFor(template, target);
  const chosen = pages
    ? template.pages.filter((p) => pages.includes(p.slug))
    : template.pages;

  const bleed = mode === "print" ? template.bleed_mm : 0;
  const pw = (template.width_mm * k + bleed * 2).toFixed(3);
  const ph = (template.height_mm * k + bleed * 2).toFixed(3);

  const printCss = mode === "print"
    ? `@page{size:${pw}mm ${ph}mm;margin:0}
       body{width:${pw}mm}
       .card-page{margin:${bleed}mm}`
    : `body{display:flex;flex-wrap:wrap;gap:${gap_mm}mm;padding:${gap_mm}mm}
       .card-page{outline:0.2mm solid rgba(0,0,0,0.15);outline-offset:0}`;

  return toString(html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>${raw(fontCss)}</style>
<style>${raw(pageCss())}</style>
<style>${raw(printCss)}</style>
</head>
<body>
${chosen.map((page) => renderPage(template, page, doc, { k, resolveUpload, resolveSticker, mode }))}
</body>
</html>`);
}

module.exports = {
  renderPage, renderElement, renderDocument, pageCss, scaleFor, ptToMm, MM_PER_IN,
  httpStickerResolver,
};
