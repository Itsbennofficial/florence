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
 *   { v: 1, template: "classic-portrait",
 *     layouts: { front: "photo-top", ... },
 *     pages:   { front: [item, ...], ... } }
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

const VERSION = 1;

const kit = JSON.parse(fs.readFileSync(path.join(config.dataDir, "card_kit.json"), "utf8"));

const FONT_IDS = new Set(kit.fonts.map((f) => f.id));
const COLOR_IDS = new Set(kit.colors.map((c) => c.id));
const STICKER_IDS = new Set(kit.stickers.map((s) => s.id));
const SIZES = new Set(kit.sizes_pt);
const ALIGNS = new Set(kit.aligns);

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
      color: COLOR_IDS.has(item.color) ? item.color : "ink",
      align: ALIGNS.has(item.align) ? item.align : (constraints.align || "center"),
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

/**
 * Validate a whole document against a template (as returned by
 * queries.cardTemplate(): pages, each carrying its zones).
 *
 * Returns { doc, warnings }. Warnings are things the customer should see but
 * which do not make the design unusable, such as a required zone left empty.
 */
function normalizeDoc(input, template) {
  if (!input || typeof input !== "object") throw new DesignError("document is not an object");
  if (Number(input.v) !== VERSION) {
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
    if (items.length > kit.limits.max_items_per_page) {
      throw new DesignError(
        `page ${page.slug} has more than ${kit.limits.max_items_per_page} items`, page.slug
      );
    }

    const out = [];
    const seen = new Set();
    for (const item of items) {
      const zone = zonesById.get(Number(item && item.zone));
      if (!zone) throw new DesignError(`item references unknown zone ${item && item.zone}`, "zone");
      if (zone.page !== page.slug) {
        throw new DesignError(`zone ${zone.id} does not belong to page ${page.slug}`, "zone");
      }
      // A zone is a slot, not a stack: one item each.
      if (seen.has(zone.id)) continue;
      seen.add(zone.id);

      const normalized = normalizeItem(item, zone);
      // Drop empty text rather than printing a blank box.
      if (normalized.kind === "text" && !normalized.text) continue;
      out.push(normalized);
      filled.add(zone.id);
    }
    pages[page.slug] = out;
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
  for (const page of template.pages) layouts[page.slug] = page.layout;

  return { doc: { v: VERSION, template: template.slug, layouts, pages }, warnings };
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

/** An empty document for a template, used when the editor first opens. */
function emptyDoc(template) {
  const pages = {};
  const layouts = {};
  for (const page of template.pages) {
    pages[page.slug] = [];
    layouts[page.slug] = page.layout;
  }
  return { v: VERSION, template: template.slug, layouts, pages };
}

/** Hex for a palette colour id. */
function colorHex(id) {
  const found = kit.colors.find((c) => c.id === id);
  return found ? found.hex : "#111111";
}

/** Font stack for a font id. */
function fontStack(id) {
  const found = kit.fonts.find((f) => f.id === id);
  return found ? found.stack : "Cabin, sans-serif";
}

module.exports = {
  VERSION, kit, normalizeDoc, emptyDoc, normalizeItem, cleanText, layoutChoices,
  colorHex, fontStack, DesignError,
};
