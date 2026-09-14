"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { config } = require("../config");

/**
 * The card design document: schema, validation and normalisation.
 *
 * A design is JSON - never canvas pixels. That makes undo/redo a stack of
 * these, makes re-rendering deterministic, and lets the print file be
 * regenerated at any resolution long after the order was placed.
 *
 * Everything here treats the document as untrusted. It arrives over HTTP and
 * ends up driving a print file, so "our own editor produced it" is not a reason
 * to skip a check.
 *
 * Shape:
 *   { v: 2, template: "classic-portrait",
 *     layouts:     { front: "photo-top", ... },
 *     backgrounds: { front: "cream", ... },
 *     pages:       { front: [entry, ...], ... } }
 *
 * A page entry is one of two things:
 *
 *   - a *slot item*, which names a template zone and inherits its geometry:
 *       { zone: 24, kind: "text", ... }
 *   - a *free element*, which carries its own geometry and stacking order:
 *       { id: "a7f3", kind: "text", x_mm, y_mm, w_mm, h_mm, rotation, z, ... }
 *
 * Free elements are what make the blank canvas work. They are allowed to run
 * off the page edge — that is how a full-bleed photo is made — but not to
 * leave it entirely, and their geometry is clamped rather than rejected, so a
 * dragged element can never produce an unsaveable document.
 *
 * `layouts` records which arrangement of each page the customer chose. Items
 * reference zones by id, and two layouts are two different sets of ids — so
 * the template must be resolved with these choices *before* the items are
 * validated, and the map written back is the resolved one, never the input's.
 *
 * item is one of:
 *   { zone, kind: "text",    text, font, size_pt, color, align }
 *   { zone, kind: "photo",   upload, scale, offset_x, offset_y }
 *   { zone, kind: "sticker", sticker, rotation, scale }
 */

// v2 added free elements: entries that carry their own geometry instead of
// naming a template zone. A v1 document has none, so upgrading one is just
// stamping the new version on it — but the bump is worth having, because old
// code reading a v2 document would drop those elements silently from a print
// file someone paid for, which is precisely what a version is for.
const VERSION = 2;
const READABLE_VERSIONS = new Set([1, 2]);

const kit = JSON.parse(fs.readFileSync(path.join(config.dataDir, "card_kit.json"), "utf8"));

const FONT_IDS = new Set(kit.fonts.map((f) => f.id));
const COLOR_IDS = new Set(kit.colors.map((c) => c.id));
const PAPER_IDS = new Set(kit.papers.map((p) => p.id));
const STICKER_IDS = new Set(kit.stickers.map((s) => s.id));
const SIZES = new Set(kit.sizes_pt);
const ALIGNS = new Set(kit.aligns);
const SHAPE_IDS = new Set((kit.shapes || []).map((s) => s.id));
const FILTER_IDS = new Set((kit.photo_filters || []).map((f) => f.id));
const MASK_IDS = new Set((kit.photo_masks || []).map((m) => m.id));
const EFFECT_IDS = new Set((kit.text_effects || []).map((e) => e.id));
const PATTERN_IDS = new Set((kit.patterns || []).map((p) => p.id));
const SPACINGS = new Set(kit.text_spacing || [0]);
const LEADINGS = new Set(kit.text_leading || [1.25]);
const HEX = /^#[0-9a-f]{6}$/i;

/**
 * A colour is a palette id or any #rrggbb: the palette is where people start,
 * not a fence. Anything else falls back rather than failing the save.
 */
function color(value, fallback = "ink") {
  if (typeof value === "string" && HEX.test(value)) return value.toLowerCase();
  return COLOR_IDS.has(value) ? value : fallback;
}

/** A colour, or "none" for a shape with no fill or no outline. */
function colorOrNone(value, fallback) {
  return value === "none" ? "none" : color(value, fallback);
}

const bool = (v) => v === true || v === 1 || v === "1" || v === "true";
const pick = (set, v, fallback) => (set.has(v) ? v : fallback);
const pickNum = (set, v, fallback) => (set.has(Number(v)) ? Number(v) : fallback);

/** The text styling both slot items and free elements share. */
function textStyling(item, defaults = {}) {
  return {
    weight: item.weight === "bold" ? "bold" : "normal",
    italic: bool(item.italic),
    caps: bool(item.caps),
    spacing: pickNum(SPACINGS, item.spacing, 0),
    leading: pickNum(LEADINGS, item.leading, 1.25),
    effect: pick(EFFECT_IDS, item.effect, "none"),
    effect_color: color(item.effect_color, defaults.effect_color || "white"),
  };
}

/** The photo treatment both slot items and free elements share. */
function photoStyling(item) {
  const [loB, hiB] = kit.limits.border_mm_range || [0, 6];
  return {
    filter: pick(FILTER_IDS, item.filter, "none"),
    mask: pick(MASK_IDS, item.mask, "none"),
    border_mm: round3(clamp(num(item.border_mm, 0), loB, hiB)),
    border_color: color(item.border_color, "white"),
    flip: bool(item.flip),
  };
}

function opacityOf(item) {
  const [lo, hi] = kit.limits.opacity_range || [0.1, 1];
  return round3(clamp(num(item.opacity, 1), lo, hi));
}

class DesignError extends Error {
  constructor(message, field) {
    super(message);
    this.name = "DesignError";
    this.field = field;
  }
}

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Control, format, surrogate and private-use characters. Zero-width spaces and
 * bidi overrides live in here too, and none of them is ever something a
 * customer meant to type - but any of them can break a layout or corrupt the
 * print render. Newline and tab are themselves control characters, so they are
 * excluded explicitly: a card message has lines.
 */
const CONTROL_CHARS = /[^\P{C}\n\t]/gu;

/** Collapse whitespace and strip control characters. Line breaks survive. */
function cleanText(raw) {
  return String(raw == null ? "" : raw)
    .replace(/\r\n?/g, "\n")
    .replace(CONTROL_CHARS, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .trim();
}

/**
 * Validate and normalise one item against the zone it claims to fill.
 * Returns the normalised item; throws DesignError on anything unusable.
 */
function normalizeItem(item, zone) {
  if (!item || typeof item !== "object") throw new DesignError("item is not an object");
  if (zone.kind !== item.kind) {
    throw new DesignError(`zone ${zone.id} is a ${zone.kind} zone, not ${item.kind}`, "kind");
  }

  const constraints = zone.constraints || {};

  if (item.kind === "text") {
    const maxChars = Math.min(
      Number(constraints.max_chars) || kit.limits.max_text_chars,
      kit.limits.max_text_chars
    );
    const text = cleanText(item.text);
    if (text.length > maxChars) {
      throw new DesignError(
        `text is longer than the ${maxChars} characters this zone allows`, "text"
      );
    }

    const allowed = Array.isArray(constraints.fonts) && constraints.fonts.length
      ? constraints.fonts.filter((f) => FONT_IDS.has(f))
      : [...FONT_IDS];
    const font = allowed.includes(item.font) ? item.font : allowed[0];
    const size = SIZES.has(Number(item.size_pt))
      ? Number(item.size_pt)
      : Number(constraints.size_pt) || kit.fonts.find((f) => f.id === font).default_pt;

    return {
      zone: zone.id,
      kind: "text",
      text,
      font,
      size_pt: size,
      color: color(item.color),
      align: ALIGNS.has(item.align) ? item.align : (constraints.align || "center"),
      ...textStyling(item),
    };
  }

  if (item.kind === "photo") {
    const upload = String(item.upload || "");
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(upload)) {
      throw new DesignError("photo is missing a valid upload reference", "upload");
    }
    const [loScale, hiScale] = kit.limits.scale_range;
    return {
      zone: zone.id,
      kind: "photo",
      upload,
      scale: clamp(num(item.scale, 1), loScale, hiScale),
      // Offsets are a fraction of the zone, so they hold at any render size.
      offset_x: clamp(num(item.offset_x, 0), -1, 1),
      offset_y: clamp(num(item.offset_y, 0), -1, 1),
      ...photoStyling(item),
    };
  }

  if (item.kind === "sticker") {
    if (!STICKER_IDS.has(item.sticker)) {
      throw new DesignError(`unknown sticker ${JSON.stringify(item.sticker)}`, "sticker");
    }
    const [loRot, hiRot] = kit.limits.rotation_range;
    const [loScale, hiScale] = kit.limits.scale_range;
    return {
      zone: zone.id,
      kind: "sticker",
      sticker: item.sticker,
      rotation: clamp(num(item.rotation, 0), loRot, hiRot),
      scale: clamp(num(item.scale, 1), loScale, hiScale),
    };
  }

  throw new DesignError(`unknown item kind ${JSON.stringify(item.kind)}`, "kind");
}

/* --- Free elements --------------------------------------------------------
   An element that carries its own geometry rather than filling a template
   zone. Everything below treats the numbers as untrusted and *clamps* rather
   than rejecting: these values come from a drag, and a customer who drags
   something too far should find it stopped at the edge, not find their card
   unsaveable.
   ------------------------------------------------------------------------- */

const ELEMENT_ID = /^[a-z0-9]{4,16}$/;

/**
 * Normalise one free element against the page it sits on.
 *
 * `bounds` is the page in millimetres plus the bleed it may run into. An
 * element is allowed to hang off the edge — that is how a full-bleed photo is
 * made — but at least `MIN_ON_PAGE` millimetres of it must remain on the card,
 * or it would be invisible in the preview and impossible to select again.
 */
const MIN_ON_PAGE = 4;

function normalizeElement(element, bounds) {
  if (!element || typeof element !== "object") throw new DesignError("element is not an object");

  const id = String(element.id || "");
  if (!ELEMENT_ID.test(id)) {
    throw new DesignError(`element has no usable id (${JSON.stringify(element.id)})`, "id");
  }
  if (!KINDS.has(element.kind)) {
    throw new DesignError(`unknown element kind ${JSON.stringify(element.kind)}`, "kind");
  }

  const minSize = kit.limits.min_element_mm[element.kind] || 4;
  const w = clamp(num(element.w_mm, minSize), minSize, bounds.maxW);
  const h = clamp(num(element.h_mm, minSize), minSize, bounds.maxH);
  // Left/top are clamped against the element's own size, so the limit is
  // "some of it is still on the card" rather than "its corner is".
  const x = clamp(num(element.x_mm, 0), MIN_ON_PAGE - w, bounds.width - MIN_ON_PAGE);
  const y = clamp(num(element.y_mm, 0), MIN_ON_PAGE - h, bounds.height - MIN_ON_PAGE);

  const [loRot, hiRot] = kit.limits.free_rotation_range;
  const geometry = {
    id,
    x_mm: round3(x),
    y_mm: round3(y),
    w_mm: round3(w),
    h_mm: round3(h),
    rotation: round3(clamp(num(element.rotation, 0), loRot, hiRot)),
    z: Math.round(clamp(num(element.z, 0), 0, kit.limits.max_z)),
  };

  if (element.kind === "text") {
    const text = cleanText(element.text);
    const max = kit.limits.max_text_chars;
    if (text.length > max) {
      throw new DesignError(`text is longer than the ${max} characters allowed`, "text");
    }
    const font = FONT_IDS.has(element.font) ? element.font : kit.fonts[0].id;
    const defaultPt = kit.fonts.find((f) => f.id === font).default_pt;
    return {
      ...geometry,
      kind: "text",
      text,
      font,
      size_pt: SIZES.has(Number(element.size_pt)) ? Number(element.size_pt) : defaultPt,
      color: color(element.color),
      align: ALIGNS.has(element.align) ? element.align : "center",
      ...textStyling(element),
      opacity: opacityOf(element),
    };
  }

  if (element.kind === "photo") {
    // An empty photo box is a box waiting for a photo — the customer added it
    // and has not chosen one yet. Rejecting that would make every save fail
    // from the moment the box appeared. A *malformed* token is still refused:
    // that is a client sending nonsense, not a customer mid-task.
    const raw = element.upload == null ? "" : String(element.upload);
    if (raw && !/^[A-Za-z0-9_-]{16,64}$/.test(raw)) {
      throw new DesignError("photo element has an unusable upload reference", "upload");
    }
    const upload = raw || null;
    const [loScale, hiScale] = kit.limits.scale_range;
    return {
      ...geometry,
      kind: "photo",
      upload,
      scale: clamp(num(element.scale, 1), loScale, hiScale),
      offset_x: clamp(num(element.offset_x, 0), -1, 1),
      offset_y: clamp(num(element.offset_y, 0), -1, 1),
      ...photoStyling(element),
      opacity: opacityOf(element),
    };
  }

  if (element.kind === "shape") {
    if (!SHAPE_IDS.has(element.shape)) {
      throw new DesignError(`unknown shape ${JSON.stringify(element.shape)}`, "shape");
    }
    const [loS, hiS] = kit.limits.stroke_mm_range || [0.2, 4];
    return {
      ...geometry,
      kind: "shape",
      shape: element.shape,
      fill: colorOrNone(element.fill, "rose"),
      stroke: colorOrNone(element.stroke, "none"),
      stroke_mm: round3(clamp(num(element.stroke_mm, 0.6), loS, hiS)),
      opacity: opacityOf(element),
    };
  }

  if (element.kind === "draw") {
    // Strokes are lists of [x, y] in thousandths of the box. Anything that is
    // not a finite pair is dropped; a stroke with nothing left is dropped too.
    const maxStrokes = kit.limits.max_draw_strokes || 80;
    const maxPoints = kit.limits.max_draw_points || 600;
    const strokes = (Array.isArray(element.strokes) ? element.strokes : [])
      .slice(0, maxStrokes)
      .map((pts) => (Array.isArray(pts) ? pts : []).slice(0, maxPoints)
        .map((pt) => (Array.isArray(pt) && pt.length >= 2
          ? [Math.round(clamp(num(pt[0]), -200, 1200)), Math.round(clamp(num(pt[1]), -200, 1200))]
          : null))
        .filter(Boolean))
      .filter((pts) => pts.length);
    const [loS, hiS] = kit.limits.stroke_mm_range || [0.2, 4];
    return {
      ...geometry,
      kind: "draw",
      strokes,
      color: color(element.color),
      width_mm: round3(clamp(num(element.width_mm, 0.8), loS, hiS)),
      opacity: opacityOf(element),
    };
  }

  if (element.kind === "qr") {
    // A link the customer typed, printed as a code. https only, bounded, and
    // stored as text: the code itself is drawn at render time.
    const raw = String(element.url || "").trim().slice(0, kit.limits.qr_url_max || 300);
    let url = "";
    try {
      const u = new URL(raw);
      if (u.protocol === "https:" || u.protocol === "http:") url = u.href;
    } catch { /* not a URL: kept empty and reported as an empty box */ }
    return {
      ...geometry,
      kind: "qr",
      url,
      color: color(element.color),
      label: cleanText(element.label).slice(0, 40),
      opacity: opacityOf(element),
    };
  }

  // sticker
  if (!STICKER_IDS.has(element.sticker)) {
    throw new DesignError(`unknown sticker ${JSON.stringify(element.sticker)}`, "sticker");
  }
  return {
    ...geometry, kind: "sticker", sticker: element.sticker,
    flip: bool(element.flip), opacity: opacityOf(element),
  };
}

const KINDS = new Set(["text", "photo", "sticker", "shape", "draw", "qr"]);

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

/** True when a page entry is a free element rather than a slot item. */
function isElement(entry) {
  return Boolean(entry && typeof entry === "object" && entry.id !== undefined
                 && entry.zone === undefined);
}

/**
 * Warn about anything that will be trimmed off.
 *
 * The safe area is the printer's guarantee: a guillotine wanders by up to a
 * millimetre or so, and anything closer to the trim than `safe_mm` may lose
 * part of itself. A photo crossing the edge is almost always deliberate;
 * *text* crossing it almost never is, so only text earns a warning.
 */
/**
 * Boxes with nothing in them.
 *
 * They are kept in the document so they do not vanish mid-edit, and skipped by
 * the renderer so nothing blank prints — which means the only way the customer
 * finds out one is still empty is by being told.
 */
function emptyElementWarnings(elements, pageSlug) {
  const messages = {
    text: "This text box is empty. Type something, or delete it.",
    photo: "This photo box is empty. Choose a photo, or delete it.",
    draw: "This drawing is empty. Draw something, or delete it.",
    qr: "This QR code has no link yet. Paste one, or delete it.",
  };
  return elements
    .filter((e) => !hasContent(e))
    .map((e) => ({ element: e.id, page: pageSlug, message: messages[e.kind] || "This box is empty." }));
}

/** Whether an element has anything to print. Shared with the renderer. */
function hasContent(element) {
  switch (element.kind) {
    case "text": return Boolean(element.text);
    case "photo": return Boolean(element.upload);
    case "draw": return Array.isArray(element.strokes) && element.strokes.length > 0;
    case "qr": return Boolean(element.url);
    case "shape": return true;
    default: return Boolean(element.sticker);
  }
}

function safeAreaWarnings(elements, template, pageSlug) {
  const out = [];
  const safe = template.safe_mm || 0;
  for (const el of elements) {
    if (el.kind !== "text") continue;
    const outside = el.x_mm < safe
      || el.y_mm < safe
      || el.x_mm + el.w_mm > template.width_mm - safe
      || el.y_mm + el.h_mm > template.height_mm - safe;
    if (outside) {
      out.push({
        element: el.id,
        page: pageSlug,
        message: `This sits within ${safe}mm of the edge and may be trimmed. Move it inwards.`,
      });
    }
  }
  return out;
}

/**
 * Validate a whole document against a template (as returned by
 * queries.cardTemplate(): pages, each carrying its zones).
 *
 * Returns { doc, warnings }. Warnings are things the customer should see but
 * which do not make the design unusable, such as a required zone left empty.
 */
function normalizeDoc(input, template) {
  if (!input || typeof input !== "object") throw new DesignError("document is not an object");
  if (!READABLE_VERSIONS.has(Number(input.v))) {
    throw new DesignError(`unsupported document version ${JSON.stringify(input.v)}`, "v");
  }
  if (input.template !== template.slug) {
    throw new DesignError("document is for a different card template", "template");
  }

  const zonesById = new Map();
  for (const page of template.pages) {
    for (const zone of page.zones) zonesById.set(zone.id, { ...zone, page: page.slug });
  }

  const pages = {};
  const warnings = [];
  const filled = new Set();

  for (const page of template.pages) {
    const raw = input.pages ? input.pages[page.slug] : null;
    const items = Array.isArray(raw) ? raw : [];
    const slotCount = items.filter((e) => !isElement(e)).length;
    if (slotCount > kit.limits.max_items_per_page) {
      throw new DesignError(
        `page ${page.slug} has more than ${kit.limits.max_items_per_page} items`, page.slug
      );
    }

    const out = [];
    const seen = new Set();
    const seenIds = new Set();
    let elementCount = 0;

    // An element may run into the bleed on every side, so its own bounds are
    // the trim plus twice the bleed rather than the trim.
    const bounds = {
      width: template.width_mm,
      height: template.height_mm,
      maxW: template.width_mm + template.bleed_mm * 2,
      maxH: template.height_mm + template.bleed_mm * 2,
    };

    for (const entry of items) {
      if (isElement(entry)) {
        if (++elementCount > kit.limits.max_elements_per_page) {
          throw new DesignError(
            `page ${page.slug} has more than ${kit.limits.max_elements_per_page} elements`,
            page.slug
          );
        }
        const element = normalizeElement(entry, bounds);
        // Two elements with the same id would make selection and deletion
        // ambiguous, and the second is almost certainly a duplicated payload.
        if (seenIds.has(element.id)) continue;
        seenIds.add(element.id);
        // Unlike a slot item, an empty element is *kept*. A box someone just
        // added and has not filled yet must not disappear from under them on
        // the next autosave — the renderer skips it instead, so nothing blank
        // reaches print, and `emptyElementWarnings` tells them it is there.
        out.push(element);
        continue;
      }

      const zone = zonesById.get(Number(entry && entry.zone));
      if (!zone) {
        throw new DesignError(`item references unknown zone ${entry && entry.zone}`, "zone");
      }
      if (zone.page !== page.slug) {
        throw new DesignError(`zone ${zone.id} does not belong to page ${page.slug}`, "zone");
      }
      // A zone is a slot, not a stack: one item each.
      if (seen.has(zone.id)) continue;
      seen.add(zone.id);

      const normalized = normalizeItem(entry, zone);
      // Drop empty text rather than printing a blank box.
      if (normalized.kind === "text" && !normalized.text) continue;
      out.push(normalized);
      filled.add(zone.id);
    }

    // Stacking is decided once, here, rather than by array position: the
    // renderer reads `z`, and a stable sort by it keeps the stored order
    // matching what is drawn.
    out.sort((a, b) => (a.z || 0) - (b.z || 0));
    pages[page.slug] = out;
    const elements = out.filter(isElement);
    warnings.push(...safeAreaWarnings(elements, template, page.slug));
    warnings.push(...emptyElementWarnings(elements, page.slug));
  }

  for (const zone of zonesById.values()) {
    if (zone.required && !filled.has(zone.id)) {
      warnings.push({ zone: zone.id, page: zone.page, message: "This still needs filling in." });
    }
  }

  // The layout map is written from the *resolved* template, not copied from
  // the input. The caller resolved the template using the input's choices, and
  // an unknown layout fell back to the default there — so this is the only
  // place the two can be guaranteed to agree, and a document can never claim a
  // layout its items were not checked against.
  const layouts = {};
  const backgrounds = {};
  const decor = {};
  for (const page of template.pages) {
    layouts[page.slug] = page.layout;
    // A page keeps its template colour unless the customer picked a paper, and
    // an unknown id falls back rather than erroring — the same rule as layouts.
    // A paper may be a palette id or any hex, like every other colour.
    const wanted = input.backgrounds && input.backgrounds[page.slug];
    backgrounds[page.slug] = PAPER_IDS.has(wanted) || (typeof wanted === "string" && HEX.test(wanted))
      ? String(wanted).toLowerCase() : null;
    // A pattern laid over the paper: id, ink colour, and how faint.
    const d = input.decor && input.decor[page.slug];
    decor[page.slug] = d && typeof d === "object" && PATTERN_IDS.has(d.pattern)
      ? {
        pattern: d.pattern,
        color: color(d.color, "ink"),
        opacity: round3(clamp(num(d.opacity, 0.35), 0.05, 1)),
        angle: Math.round(clamp(num(d.angle, 160), 0, 359)),
      }
      : null;
  }

  return {
    doc: { v: VERSION, template: template.slug, layouts, backgrounds, decor, pages },
    warnings,
  };
}

/**
 * The layout choices a document is asking for.
 *
 * Read before the template is resolved, so it cannot depend on a template —
 * and treated as untrusted: only string values survive, and the resolver
 * discards anything it does not recognise.
 */
function layoutChoices(input) {
  const raw = input && typeof input === "object" ? input.layouts : null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out = {};
  for (const [page, layout] of Object.entries(raw)) {
    if (typeof layout === "string" && /^[a-z0-9-]{1,40}$/.test(layout)) out[page] = layout;
  }
  return out;
}

/**
 * Zone references in a document that the template no longer has.
 *
 * The renderer draws a zone only when an item matches it, so an item pointing
 * at a zone that has gone simply *disappears* — and a card someone ordered
 * would print blank with nothing raising a hand. Anything about to be printed
 * or emailed checks this first and refuses loudly instead.
 *
 * Free elements carry their own geometry and cannot be orphaned this way, so
 * they are not considered here.
 */
function unresolvedZones(doc, template) {
  const known = new Set();
  for (const page of template.pages) {
    for (const zone of page.zones) known.add(zone.id);
  }

  const missing = [];
  for (const page of template.pages) {
    for (const entry of (doc.pages && doc.pages[page.slug]) || []) {
      if (isElement(entry)) continue;
      if (!known.has(Number(entry.zone))) missing.push({ page: page.slug, zone: entry.zone });
    }
  }
  return missing;
}

/** An empty document for a template, used when the editor first opens. */
function emptyDoc(template) {
  const pages = {};
  const layouts = {};
  const backgrounds = {};
  const decor = {};
  for (const page of template.pages) {
    pages[page.slug] = [];
    layouts[page.slug] = page.layout;
    backgrounds[page.slug] = null;
    decor[page.slug] = null;
  }
  return { v: VERSION, template: template.slug, layouts, backgrounds, decor, pages };
}

/** Hex for a palette colour id, or a hex passed through. */
function colorHex(id) {
  if (typeof id === "string" && HEX.test(id)) return id.toLowerCase();
  const found = kit.colors.find((c) => c.id === id);
  return found ? found.hex : "#111111";
}

/** Hex for a paper id or a chosen hex, or null so the page keeps its template colour. */
function paperHex(id) {
  if (typeof id === "string" && HEX.test(id)) return id.toLowerCase();
  const found = kit.papers.find((p) => p.id === id);
  return found ? found.hex : null;
}

/** Font stack for a font id. */
function fontStack(id) {
  const found = kit.fonts.find((f) => f.id === id);
  return found ? found.stack : "Cabin, sans-serif";
}

module.exports = {
  VERSION, kit, normalizeDoc, emptyDoc, normalizeItem, normalizeElement, isElement,
  cleanText, layoutChoices, paperHex, unresolvedZones, hasContent,
  colorHex, fontStack, DesignError,
};
