"use strict";

/**
 * Group cards. The owner of a draft opens signing; anyone with the signing
 * link adds a name and a few words, no account needed; the owner then lays
 * the signatures onto the card and orders it as usual.
 *
 * Signatures become ordinary free text elements in the design document, so
 * the editor, the preview and the print file show them by the same code that
 * shows everything else. Nothing downstream knows a group card is different.
 */

const crypto = require("node:crypto");
const { db, tx } = require("../db");
const model = require("./model");
const designs = require("./designs");

const MAX_SIGNATURES = 36;      // fits one inside page at a readable size
const NAME_MAX = 40;
const MESSAGE_MAX = 160;
const SIG_PREFIX = "sig";       // element ids: sig + 8 hex, within /^[a-z0-9]{4,16}$/

const selByShare = db.prepare(`
  SELECT d.id, d.token, d.share_token, d.signing_open, d.status, t.slug AS template_slug,
         t.title AS template_title, p.slug AS product_slug
  FROM card_designs d
  JOIN card_templates t ON t.id = d.template_id
  LEFT JOIN products p ON p.id = t.product_id
  WHERE d.share_token = ?`);
const setShare = db.prepare(`
  UPDATE card_designs SET share_token = ?, signing_open = 1, updated_at = datetime('now')
  WHERE id = ? AND status = 'draft'`);
const setOpen = db.prepare(`
  UPDATE card_designs SET signing_open = ?, updated_at = datetime('now') WHERE id = ?`);
const insSig = db.prepare(`
  INSERT INTO card_signatures (design_id, name, message) VALUES (?, ?, ?)`);
const selSigs = db.prepare(`
  SELECT id, name, message, created_at FROM card_signatures
  WHERE design_id = ? ORDER BY id`);
const countSigs = db.prepare("SELECT COUNT(*) AS n FROM card_signatures WHERE design_id = ?");
const delSig = db.prepare("DELETE FROM card_signatures WHERE id = ? AND design_id = ?");

/** Which page signatures go on: the first inside page, else the back. */
function signingPage(template) {
  const inside = template.pages.find((p) => p.slug === "inside-left" && p.editable);
  return inside || template.pages.find((p) => p.editable && p.slug !== "front") || null;
}

/** Whether this template can be a group card at all. */
function supports(template) {
  return Boolean(signingPage(template));
}

function openSigning(design) {
  if (design.status !== "draft") throw new model.DesignError("this design has already been submitted", "status");
  if (!design.share_token) {
    setShare.run(crypto.randomBytes(18).toString("base64url"), design.id);
  } else {
    setOpen.run(1, design.id);
  }
  return designs.load(design.token);
}

function closeSigning(design) {
  setOpen.run(0, design.id);
  return designs.load(design.token);
}

function byShareToken(token) {
  if (!token || !/^[A-Za-z0-9_-]{16,64}$/.test(String(token))) return null;
  return selByShare.get(token) || null;
}

function signatures(designId) {
  return selSigs.all(designId);
}

class SignError extends Error {
  constructor(message, field) {
    super(message);
    this.name = "SignError";
    this.field = field;
  }
}

/** Add one signature to a design that is open for signing. */
function sign(shared, { name, message }) {
  if (!shared.signing_open || shared.status !== "draft") {
    throw new SignError("Signing on this card has closed.", "closed");
  }
  const cleanName = model.cleanText(name).replace(/\s+/g, " ").slice(0, NAME_MAX).trim();
  const cleanMessage = model.cleanText(message).slice(0, MESSAGE_MAX).trim();
  if (!cleanName) throw new SignError("Add your name so they know who it's from.", "name");
  if (!cleanMessage) throw new SignError("Write a few words.", "message");
  if (countSigs.get(shared.id).n >= MAX_SIGNATURES) {
    throw new SignError(`This card is full — ${MAX_SIGNATURES} people have signed it.`, "full");
  }
  insSig.run(shared.id, cleanName, cleanMessage);
  return { name: cleanName, message: cleanMessage };
}

function removeSignature(design, id) {
  return delSig.run(Number(id), design.id).changes > 0;
}

/**
 * Lay the signatures onto the card as text elements and save.
 *
 * A grid on the signing page, two columns on a portrait card, sized so the
 * whole set fits: more people, smaller type, down to a floor where it stops
 * being readable — which is what MAX_SIGNATURES is set from. Existing
 * signature elements are replaced, so re-placing after a new signature
 * arrives never duplicates anyone. Anything else on the page is kept.
 */
function place(design, template) {
  const page = signingPage(template);
  if (!page) throw new model.DesignError("this card has nowhere for signatures", "page");
  const sigs = signatures(design.id);

  const doc = design.doc;
  const entries = (doc.pages[page.slug] || []).filter(
    (e) => !(model.isElement(e) && String(e.id).startsWith(SIG_PREFIX)));

  const margin = 9;
  const W = template.width_mm, H = template.height_mm;
  const cols = sigs.length <= 6 ? 1 : 2;
  const rows = Math.ceil(sigs.length / cols) || 1;
  const gap = 3;
  const cellW = (W - margin * 2 - gap * (cols - 1)) / cols;
  const cellH = (H - margin * 2 - gap * (rows - 1)) / rows;
  // Type follows the cell: roughly two lines of message and a name.
  const allowed = model.kit.sizes_pt;
  const wantPt = Math.max(10, Math.min(16, Math.floor(cellH * 0.85)));
  const size_pt = allowed.filter((s) => s <= wantPt).pop() || allowed[0];

  let z = 200;
  sigs.forEach((s, i) => {
    const c = i % cols, r = Math.floor(i / cols);
    entries.push({
      id: SIG_PREFIX + crypto.randomBytes(4).toString("hex"),
      kind: "text",
      text: `${s.message}\n— ${s.name}`,
      font: "caveat",
      size_pt,
      color: template.text_ink || "ink",
      align: cols === 1 ? "left" : "left",
      x_mm: margin + c * (cellW + gap),
      y_mm: margin + r * (cellH + gap),
      w_mm: cellW,
      h_mm: cellH,
      rotation: 0,
      z: z++,
    });
  });
  doc.pages[page.slug] = entries;
  return { ...designs.save(design, template, doc), page: page.slug, count: sigs.length };
}

module.exports = {
  supports, signingPage, openSigning, closeSigning, byShareToken, signatures, sign,
  removeSignature, place, SignError, MAX_SIGNATURES, NAME_MAX, MESSAGE_MAX,
};
