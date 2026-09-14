"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { config } = require("../config");
const { html, raw, toString } = require("../render");
const model = require("./model");
const qr = require("./qr");
// The same module the browser editor imports: one implementation of how an
// element paints, so the screen and the print file cannot disagree.
const paint = require("../../public/js/card-paint.js");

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

const hasContent = model.hasContent;

/* --- Zone contents -------------------------------------------------------- */

function renderText(item, zone, k) {
  // Style and markup both come from card-paint, which escapes the text itself
  // and preserves the customer's line breaks.
  const clean = { ...item, text: model.cleanText(item.text) };
  return html`<div class="cz-item--text" style="${raw(paint.textStyle(model.kit, clean, k))}">${
    raw(paint.textHtml(model.kit, clean))}</div>`;
}

function renderPhoto(item, zone, resolveUpload, k = 1) {
  const url = resolveUpload(item.upload);
  if (!url) return html``;
  // Pan and zoom are expressed as a scale plus an offset in fractions of the
  // zone, so they mean the same thing at screen size and at 300dpi. The
  // frame carries the mask, border and opacity; the image the pan, zoom,
  // flip and filter.
  return html`<span class="cz-frame" style="${raw(paint.photoFrameStyle(model.kit, item, k))}"><span
    class="cz-frame__in" style="${raw(paint.photoInnerStyle(model.kit, item))}"><img
    class="cz-item--photo" src="${url}" alt="" style="${raw(paint.photoStyle(model.kit, item))}"></span></span>`;
}

function renderSticker(item, resolveSticker, { transform = true } = {}) {
  const url = resolveSticker(item.sticker);
  if (!url) return html``;
  // A slot sticker carries its own rotation and scale. A free element is
  // rotated and sized by its wrapper, so applying them again here would
  // compound the rotation and shrink the image inside its own box.
  const style = transform
    ? `transform:rotate(${item.rotation}deg) scale(${item.scale})`
    : paint.stickerStyle(item);
  return html`<img class="cz-item--sticker" src="${url}" alt=""
    style="${raw(style)}">`;
}

/** A link as a printed code, on a white quiet zone, with an optional caption. */
function renderQr(item, k, resolveQr) {
  const src = resolveQr(item.url, model.colorHex(item.color));
  if (!src) return html``;
  const cap = item.label
    ? html`<span class="cz-qr__label" style="${raw(`font-size:${(2.4 * k).toFixed(3)}mm;color:${model.colorHex(item.color)}`)}">${item.label}</span>`
    : "";
  return html`<span class="cz-item--qr" style="${raw(`padding:${(1 * k).toFixed(3)}mm`)}"><img src="${src}" alt="">${cap}</span>`;
}

/* --- Free elements -------------------------------------------------------- */

/**
 * One free element: its own box, its own rotation, its own place in the stack.
 *
 * Geometry is in millimetres exactly as a zone's is, so an element behaves the
 * same way on screen and at 300dpi — and an element deliberately hanging off
 * the trim is clipped by the page, which is what produces a full bleed.
 */
function renderElement(element, { k, resolveUpload, resolveSticker, resolveQr = qr.dataUri }) {
  const style = [
    `left:${(element.x_mm * k).toFixed(3)}mm`,
    `top:${(element.y_mm * k).toFixed(3)}mm`,
    `width:${(element.w_mm * k).toFixed(3)}mm`,
    `height:${(element.h_mm * k).toFixed(3)}mm`,
    `z-index:${element.z || 0}`,
  ];
  if (element.rotation) style.push(`transform:rotate(${element.rotation}deg)`);
  const extra = paint.elementExtraStyle(element);
  if (extra) style.push(extra);

  // The content sits in an inner box that does the clipping, and the outer box
  // carries the position and the rotation. The editor needs that split so its
  // resize handles — which hang outside the element — are not clipped away by
  // the element's own overflow; and because the editor and the print renderer
  // must produce the *same* structure to be styled by the same file, the split
  // lives here too rather than only in the editor.
  return html`<div class="card-el ce-${element.kind}" style="${raw(style.join(";"))}">
    <div class="card-el__body">
      ${element.kind === "text" ? renderText(element, null, k) : ""}
      ${element.kind === "photo" ? renderPhoto(element, null, resolveUpload, k) : ""}
      ${element.kind === "sticker"
        ? renderSticker(element, resolveSticker, { transform: false })
        : ""}
      ${element.kind === "shape" ? raw(paint.shapeSvg(model.kit, element, k)) : ""}
      ${element.kind === "draw" ? raw(paint.drawSvg(model.kit, element, k)) : ""}
      ${element.kind === "qr" ? renderQr(element, k, resolveQr) : ""}
    </div>
  </div>`;
}

/** Default: the browser-served path, correct for the editor and HTTP previews. */
function httpStickerResolver(id) {
  return `/img/stickers/${id}.svg`;
}

/**
 * Page artwork is stored as its public path (/img/card-art/<slug>/front.svg)
 * and passes straight through for the browser. A print render running from
 * file:// supplies its own resolver that inlines the file, exactly as it does
 * for stickers — the same class of bug, the same fix.
 */
function httpArtResolver(src) {
  return src || null;
}

/* --- Pages ---------------------------------------------------------------- */

/**
 * One card page as a positioned block. `mode` is "print" or "preview":
 * preview keeps a hairline edge so a white card is visible against white,
 * print draws nothing but the artwork.
 */
/**
 * The QR block for a video message card: the code and a one-line caption,
 * on the back page. Geometry in mm like everything else, so the printed code
 * is a scannable 20mm whatever the trim. A portrait back puts it centred
 * above the maker's mark; a postcard back tucks it into the address half,
 * clear of the stamp box and the address lines.
 */
function renderVideoBlock(template, page, video, k) {
  if (!video || !video.qr || page.slug !== "back") return "";
  const W = template.width_mm, H = template.height_mm;
  const size = 20;
  const landscape = W > H;
  const x = landscape ? W / 2 + 8 : (W - size) / 2;
  const y = landscape ? 8 : H - 58;
  const captionW = landscape ? 40 : Math.min(W - 10, 60);
  const captionX = landscape ? x + size + 3 : (W - captionW) / 2;
  const captionY = landscape ? y + 4 : y + size + 2.5;
  const mm = (v) => `${(v * k).toFixed(3)}mm`;
  return html`<div class="card-video" aria-hidden="true">
    <img class="card-video__qr" src="${video.qr}" alt=""
         style="${raw(`left:${mm(x)};top:${mm(y)};width:${mm(size)};height:${mm(size)};padding:${mm(1)}`)}">
    <div class="card-video__caption"
         style="${raw(`left:${mm(captionX)};top:${mm(captionY)};width:${mm(captionW)};`
           + `font-size:${mm(2.4)};text-align:${landscape ? "left" : "center"};`
           + `color:${template.text_ink === "white" ? "#ffffff" : "#111111"}`)}">
      Scan for a video message
    </div>
  </div>`;
}

function renderPage(template, page, doc, {
  k = 1, resolveUpload, resolveSticker = httpStickerResolver,
  resolveArt = httpArtResolver, mode = "preview", video = null, target = null,
  resolveQr = qr.dataUri,
} = {}) {
  const items = itemsByZone(doc, page.slug);
  const elements = elementsOn(doc, page.slug);
  const w = (template.width_mm * k).toFixed(3);
  const h = (template.height_mm * k).toFixed(3);
  // The customer's chosen paper wins; failing that the template's own colour.
  const chosenPaper = model.paperHex(doc.backgrounds && doc.backgrounds[page.slug]);
  const background = chosenPaper || page.background_color;
  // A pattern over the paper. It replaces the artwork like a paper does: the
  // drawing was made for its own plain ground.
  const decor = doc.decor && doc.decor[page.slug];
  const patternStyle = decor ? paint.patternCss(model.kit, decor, background, k) : "";

  // The design's artwork sits under everything. It is drawn 3mm past the trim
  // on every side (see tools/make_card_art.py), so it is positioned at -3mm
  // and sized to trim + 6mm: the overdraw is clipped by the page on screen and
  // becomes real bleed in print. When the customer has picked a paper of
  // their own the artwork is dropped, since it was drawn for its own paper.
  const artSrc = chosenPaper || patternStyle ? null : resolveArt(page.background);
  const bleed = template.bleed_mm || 3;
  const art = artSrc
    ? html`<img class="card-art" src="${artSrc}" alt="" draggable="false"
             style="${raw(`left:${(-bleed * k).toFixed(3)}mm;top:${(-bleed * k).toFixed(3)}mm;`
               + `width:${((template.width_mm + bleed * 2) * k).toFixed(3)}mm;`
               + `height:${((template.height_mm + bleed * 2) * k).toFixed(3)}mm`)}">`
    : "";

  // In print the page is wrapped in a sheet the size of trim + bleed, in the
  // same paper colour, and the page itself stops clipping: the artwork's
  // overdraw and anything the customer hung off the trim run on into the
  // bleed and the sheet clips at its edge. That is a real bleed rather than
  // a trim-sized card sitting on a white border, which is what the printer
  // used to receive.
  //
  // The sheet is the *ordered* trim, not the template's scaled by k: A6 and
  // A5 are not quite the same shape (ISO sizes are rounded to the mm), so a
  // 105x148 layout scaled to 148 wide is 208.6 tall, not 210. The printer
  // gets a true A5 sheet and the layout sits centred on it; the 0.7mm either
  // side is inside the bleed the artwork already covers.
  const sheetW = (target ? target.width_mm : template.width_mm * k) + bleed * 2;
  const sheetH = (target ? target.height_mm : template.height_mm * k) + bleed * 2;
  const padX = (sheetW - template.width_mm * k) / 2;
  const padY = (sheetH - template.height_mm * k) / 2;
  const sheetOpen = mode === "print"
    ? html`<div class="card-sheet" style="${raw(
        `width:${sheetW.toFixed(3)}mm;height:${sheetH.toFixed(3)}mm;`
        + `padding:${padY.toFixed(3)}mm ${padX.toFixed(3)}mm;background:${background}`)}">`
    : "";
  const sheetClose = mode === "print" ? html`</div>` : "";

  return html`${sheetOpen}<div class="card-page ${mode === "print" ? "is-print" : ""}"
    data-page="${page.slug}"
    style="${raw(`width:${w}mm;height:${h}mm;background:${background};${patternStyle}`)}">
    ${art}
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
        ${item.kind === "photo" ? renderPhoto(item, zone, resolveUpload, k) : ""}
        ${item.kind === "sticker" ? renderSticker(item, resolveSticker) : ""}
      </div>`;
    })}
    ${elements.map((element) => renderElement(element, { k, resolveUpload, resolveSticker, resolveQr }))}
    ${renderVideoBlock(template, page, video, k)}
  </div>${sheetClose}`;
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
  resolveArt = httpArtResolver,
  target = null,
  mode = "preview",
  pages = null,
  fontCss = "",
  gap_mm = 6,
  video = null,
} = {}) {
  const k = scaleFor(template, target);
  const chosen = pages
    ? template.pages.filter((p) => pages.includes(p.slug))
    : template.pages;

  const bleed = mode === "print" ? template.bleed_mm : 0;
  // The ordered trim when there is one, for the reason given in renderPage.
  const pw = ((target ? target.width_mm : template.width_mm * k) + bleed * 2).toFixed(3);
  const ph = ((target ? target.height_mm : template.height_mm * k) + bleed * 2).toFixed(3);

  // body{margin:0} in both: the browser's default 8px margin is not part of
  // the geometry the window or the @page size was computed from, and it
  // shifted and cropped every preview by that much.
  const printCss = mode === "print"
    ? `@page{size:${pw}mm ${ph}mm;margin:0}
       body{margin:0;width:${pw}mm}`
    : `body{margin:0;display:flex;flex-wrap:wrap;gap:${gap_mm}mm;padding:${gap_mm}mm}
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
${chosen.map((page) => renderPage(template, page, doc,
  { k, resolveUpload, resolveSticker, resolveArt, mode, video, target }))}
</body>
</html>`);
}

module.exports = {
  renderPage, renderElement, renderDocument, pageCss, scaleFor, ptToMm, MM_PER_IN,
  httpStickerResolver, httpArtResolver,
};
