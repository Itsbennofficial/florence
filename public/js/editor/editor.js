/* ---------------------------------------------------------------------------
   Card editor.

   The design is a JSON document, and every interaction is a change to that
   document followed by a re-render. Nothing reads state back out of the DOM,
   which is what makes undo/redo a plain stack of snapshots and what keeps the
   editor's canvas and the server's print render in agreement.

   Geometry comes from the template in millimetres and is applied with CSS mm
   units, exactly as server/card/render.js does, using the same card.css. The
   stage then scales the whole page to fit the viewport, so fitting the screen
   never changes the layout - only how large it is drawn.
   --------------------------------------------------------------------------- */

import * as paint from "/js/card-paint.js";

const boot = JSON.parse(document.getElementById("ed-boot").textContent);
const { template, kit, productSlug } = boot;
const ideas = boot.ideas || [];

const PX_PER_MM = 96 / 25.4;

const state = {
  video: boot.video || null,   // the design's video message, if any (see renderVideoPanel)
  doc: boot.design.doc,
  uploads: new Map(boot.design.uploads.map((u) => [u.token, u])),
  page: template.pages.find((p) => p.editable)?.slug || template.pages[0].slug,
  // What is selected: null, {kind:"zone", id} for a template slot, or
  // {kind:"el", id} for a free element. One field rather than two, so every
  // branch that cares has a single thing to read.
  sel: null,
  warnings: [],
  // Which panel is open instead of a selection's fields: "layouts", or null.
  // Selecting something clears it, and vice versa — the panel shows one thing.
  tool: null,
  selected: null,
  // Pen mode: pointer gestures on the selected drawing add strokes instead of
  // moving it. On by default when a drawing is created or selected.
  pen: false,
  // Which sticker group and ideas group the panels are showing.
  stickerGroup: null,
  ideaGroup: null,
  size: boot.variants.find((v) => v.selected)?.slug || boot.variants[0]?.slug || null,
  history: [],
  future: [],
  saving: false,
  dirty: false,
};

const el = {
  pages: document.querySelector("[data-pages]"),
  stage: document.querySelector("[data-stage]"),
  film: document.querySelector("[data-film]"),
  panel: document.querySelector("[data-panel]"),
  panelTitle: document.querySelector("[data-panel-title]"),
  panelBody: document.querySelector("[data-panel-body]"),
  saved: document.querySelector("[data-saved-state]"),
  undo: document.querySelector('[data-act="undo"]'),
  redo: document.querySelector('[data-act="redo"]'),
  modal: document.querySelector("[data-modal]"),
  modalTitle: document.querySelector("[data-modal-title]"),
  modalBody: document.querySelector("[data-modal-body]"),
  modalFoot: document.querySelector("[data-modal-foot]"),
  toast: document.querySelector("[data-toast]"),
};

/* --- Document helpers ------------------------------------------------------ */

const clone = (v) => JSON.parse(JSON.stringify(v));

function pageOf(slug) {
  return template.pages.find((p) => p.slug === slug);
}

/**
 * The layout a page is currently using.
 *
 * Read from the document, not stored on the page, so changing layout is an
 * ordinary document mutation — which means undo and redo restore the zone set
 * along with the items, for free. An unrecognised slug falls back to the
 * default, matching what the server does when it resolves the template.
 */
function layoutOn(slug) {
  const page = pageOf(slug);
  const wanted = state.doc.layouts && state.doc.layouts[slug];
  const list = (page && page.layouts) || [];
  return list.find((l) => l.slug === wanted)
    || list.find((l) => l.is_default)
    || list[0]
    || { slug: "as-designed", label: "As designed", zones: [] };
}

function zonesOn(slug) {
  return layoutOn(slug).zones;
}

function zoneOf(id) {
  for (const page of template.pages) {
    const zone = zonesOn(page.slug).find((z) => z.id === id);
    if (zone) return { zone, page };
  }
  return { zone: null, page: null };
}

function itemsOn(slug) {
  if (!state.doc.pages[slug]) state.doc.pages[slug] = [];
  return state.doc.pages[slug];
}

function itemFor(zoneId) {
  const { page } = zoneOf(zoneId);
  if (!page) return null;
  return itemsOn(page.slug).find((i) => i.zone === zoneId) || null;
}

/**
 * Apply a change to the document. Every mutation goes through here so history
 * and autosave cannot be bypassed by a stray edit somewhere else.
 *
 * `coalesce` folds a run of changes into one history entry. A drag produces a
 * change on every pointer move, and without this a single gesture would need
 * forty undos to take back.
 */
let coalescing = false;

function commit(mutate, { rerender = true, coalesce = false } = {}) {
  if (!coalesce || !coalescing) {
    state.history.push(clone(state.doc));
    if (state.history.length > 60) state.history.shift();
    state.future.length = 0;
  }
  if (coalesce) coalescing = true;
  mutate(state.doc);
  state.dirty = true;
  if (rerender) render();
  updateHistoryButtons();
  // A coalesced run schedules its save once, when the gesture ends: saving on
  // every pointer move would put the network in the middle of a drag.
  if (!coalesce) scheduleSave();
}

/** End a coalesced run, so the next change starts a fresh history entry. */
function endCoalesce() {
  coalescing = false;
}

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

/**
 * Shorten text to a limit without cutting a word in half.
 *
 * Falls back to a hard cut only when the first word is itself longer than the
 * limit, which is the one case where there is no boundary to find.
 */
function trimToWord(text, max) {
  const cut = text.slice(0, max);
  const boundary = cut.lastIndexOf(" ");
  return (boundary > max * 0.5 ? cut.slice(0, boundary) : cut).trimEnd();
}

/**
 * Move the work across when the layout changes.
 *
 * Two layouts are two different sets of zone ids, so nothing carries over by
 * id. Items are matched onto the new layout's zones of the same kind, in the
 * order they appeared — which is what someone expects when they swap "photo
 * above" for "photo below": the words stay the words and the photo stays the
 * photo.
 *
 * Text is truncated to the new zone's limit here, because over-long text is
 * the one thing the server rejects outright rather than clamping — and losing
 * a save is worse than losing a few characters that are reported. Fonts and
 * sizes are left alone: the server falls back on those, and its normalised
 * document is adopted on the next save.
 */
function migrateItems(items, fromZones, toZones) {
  const queues = new Map();
  for (const z of toZones) {
    if (!queues.has(z.kind)) queues.set(z.kind, []);
    queues.get(z.kind).push(z);
  }

  const order = new Map(fromZones.map((z, i) => [z.id, i]));
  const sorted = [...items].sort(
    (a, b) => (order.get(a.zone) ?? 0) - (order.get(b.zone) ?? 0)
  );

  const out = [];
  let dropped = 0;
  let trimmed = 0;

  for (const item of sorted) {
    const target = (queues.get(item.kind) || []).shift();
    if (!target) { dropped++; continue; }
    const moved = { ...item, zone: target.id };
    if (item.kind === "text" && typeof moved.text === "string") {
      const max = Number(target.constraints && target.constraints.max_chars)
        || kit.limits.max_text_chars;
      if (moved.text.length > max) {
        moved.text = trimToWord(moved.text, max);
        trimmed++;
      }
    }
    out.push(moved);
  }
  return { items: out, dropped, trimmed };
}

/** Switch a page to another layout, carrying the work across. */
function setLayout(pageSlug, layoutSlug) {
  const page = pageOf(pageSlug);
  const next = (page.layouts || []).find((l) => l.slug === layoutSlug);
  if (!next || layoutOn(pageSlug).slug === layoutSlug) return;

  const from = zonesOn(pageSlug);
  const result = migrateItems(itemsOn(pageSlug), from, next.zones);

  commit((doc) => {
    if (!doc.layouts) doc.layouts = {};
    doc.layouts[pageSlug] = layoutSlug;
    doc.pages[pageSlug] = result.items;
  });
  state.sel = null;
  render();

  const notes = [];
  if (result.dropped) {
    notes.push(result.dropped === 1
      ? "1 item had nowhere to go and was removed"
      : `${result.dropped} items had nowhere to go and were removed`);
  }
  if (result.trimmed) {
    notes.push(result.trimmed === 1
      ? "1 message was shortened to fit"
      : `${result.trimmed} messages were shortened to fit`);
  }
  toast(notes.length
    ? `${next.label}. ${notes.join(", ")}. Undo to go back.`
    : `${next.label}.`);
}

function setItem(zoneId, patch, opts) {
  commit((doc) => {
    const { page } = zoneOf(zoneId);
    const items = doc.pages[page.slug] || (doc.pages[page.slug] = []);
    const i = items.findIndex((x) => x.zone === zoneId);
    if (i === -1) items.push({ zone: zoneId, ...patch });
    else items[i] = { ...items[i], ...patch };
  }, opts);
}

function clearItem(zoneId) {
  commit((doc) => {
    const { page } = zoneOf(zoneId);
    const items = doc.pages[page.slug] || [];
    const i = items.findIndex((x) => x.zone === zoneId);
    if (i !== -1) items.splice(i, 1);
  });
}

/* --- Free elements --------------------------------------------------------
   A free element carries its own geometry instead of filling a zone. Zones and
   elements coexist on a page: a template's slots stay clickable, and anything
   added from the rail lands as an element that can be dragged, resized,
   rotated and stacked.
   ------------------------------------------------------------------------- */

const MIN_ON_PAGE = 4;

/** Every element on a page, back to front. */
function elementsOn(slug) {
  return itemsOn(slug).filter(isElement).sort((a, b) => (a.z || 0) - (b.z || 0));
}

function isElement(entry) {
  return Boolean(entry && entry.id !== undefined && entry.zone === undefined);
}

function elementFor(id) {
  for (const page of template.pages) {
    const found = itemsOn(page.slug).find((e) => isElement(e) && e.id === id);
    if (found) return { element: found, page };
  }
  return { element: null, page: null };
}

/**
 * A short id, generated here rather than server-side because an element has to
 * exist the instant it is dropped on the page. The server validates the shape
 * and only has to reject a duplicate, never mint one.
 */
function newElementId() {
  return Math.random().toString(36).slice(2, 10).replace(/[^a-z0-9]/g, "0").padEnd(8, "0");
}

/** One more than the highest z on the page, so a new element lands on top. */
function nextZ(slug) {
  return Math.min(kit.limits.max_z,
                  elementsOn(slug).reduce((n, e) => Math.max(n, e.z || 0), 0) + 10);
}

const DEFAULT_SIZE_MM = {
  text: { w: 70, h: 20 },
  photo: { w: 60, h: 60 },
  sticker: { w: 24, h: 24 },
  shape: { w: 40, h: 40 },
  draw: { w: 70, h: 70 },
  qr: { w: 26, h: 30 },
};

/**
 * Add an element, centred on the page unless a spot is given.
 *
 * Nudged down and right when something is already at the centre, so adding
 * three text boxes in a row does not stack them invisibly on top of each
 * other.
 */
function addElement(kind, extra = {}) {
  const slug = state.page;
  const page = pageOf(slug);
  if (!page.editable) { toast(`${page.label} cannot be changed.`); return null; }
  if (elementsOn(slug).length >= kit.limits.max_elements_per_page) {
    toast(`That is as much as one side will hold (${kit.limits.max_elements_per_page} pieces).`);
    return null;
  }

  const size = kind === "draw"
    ? { w: Math.round(template.width_mm * 0.8), h: Math.round(template.height_mm * 0.6) }
    : DEFAULT_SIZE_MM[kind];
  const taken = elementsOn(slug).length;
  const offset = (taken % 6) * 4;
  const id = newElementId();

  const base = {
    id, kind,
    x_mm: clampX((template.width_mm - size.w) / 2 + offset, size.w),
    y_mm: clampY((template.height_mm - size.h) / 2 + offset, size.h),
    w_mm: size.w,
    h_mm: size.h,
    rotation: 0,
    z: nextZ(slug),
  };

  const defaults = {
    text: { text: "", font: kit.fonts[0].id, size_pt: kit.fonts[0].default_pt,
            color: template.text_ink || "ink", align: "center",
            weight: "normal", italic: false, caps: false, spacing: 0, leading: 1.25,
            effect: "none", effect_color: "white", opacity: 1 },
    photo: { upload: null, scale: 1, offset_x: 0, offset_y: 0,
             filter: "none", mask: "none", border_mm: 0, border_color: "white", flip: false, opacity: 1 },
    sticker: { sticker: kit.stickers[0].id, flip: false, opacity: 1 },
    shape: { shape: "rect", fill: "rose", stroke: "none", stroke_mm: 0.6, opacity: 1 },
    draw: { strokes: [], color: template.text_ink || "ink", width_mm: 0.8, opacity: 1 },
    qr: { url: "", label: "", color: "ink", opacity: 1 },
  };

  commit((doc) => {
    const items = doc.pages[slug] || (doc.pages[slug] = []);
    items.push({ ...base, ...defaults[kind], ...extra });
  });
  state.tool = null;
  state.sel = { kind: "el", id };
  state.pen = kind === "draw";
  render();
  return id;
}

/**
 * Change an element.
 *
 * Geometry is clamped *here* rather than in each caller, so the invariant
 * "some of it is still on the card" holds however the change arrives — a drag,
 * an arrow key, a slider, or a call from anywhere else. The server applies the
 * same limits on save; this is what keeps the screen agreeing with it in the
 * meantime.
 */
function setElement(id, patch, opts) {
  commit((doc) => {
    const { page } = elementFor(id);
    if (!page) return;
    const items = doc.pages[page.slug] || [];
    const i = items.findIndex((x) => isElement(x) && x.id === id);
    if (i === -1) return;

    const next = { ...items[i], ...patch };
    const size = clampSize(next.kind, next.w_mm, next.h_mm);
    next.w_mm = round3(size.w);
    next.h_mm = round3(size.h);
    next.x_mm = round3(clampX(next.x_mm, next.w_mm));
    next.y_mm = round3(clampY(next.y_mm, next.h_mm));
    const [lo, hi] = kit.limits.free_rotation_range;
    next.rotation = round3(Math.min(hi, Math.max(lo, next.rotation || 0)));
    next.z = Math.round(Math.min(kit.limits.max_z, Math.max(0, next.z || 0)));
    items[i] = next;
  }, opts);
}

function removeElement(id) {
  commit((doc) => {
    const { page } = elementFor(id);
    if (!page) return;
    const items = doc.pages[page.slug] || [];
    const i = items.findIndex((x) => isElement(x) && x.id === id);
    if (i !== -1) items.splice(i, 1);
  });
  state.sel = null;
  render();
}

function duplicateElement(id) {
  const { element, page } = elementFor(id);
  if (!element || !page) return;
  const copy = {
    ...clone(element),
    id: newElementId(),
    x_mm: clampX(element.x_mm + 5, element.w_mm),
    y_mm: clampY(element.y_mm + 5, element.h_mm),
    z: nextZ(page.slug),
  };
  commit((doc) => { (doc.pages[page.slug] || (doc.pages[page.slug] = [])).push(copy); });
  state.sel = { kind: "el", id: copy.id };
  render();
}

/**
 * Restack. Expressed as "swap with the neighbour above/below" rather than
 * "+1", because z values are spaced by ten and a single increment would leave
 * the order unchanged.
 */
function layerElement(id, where) {
  const { element, page } = elementFor(id);
  if (!element || !page) return;
  const order = elementsOn(page.slug);
  const at = order.findIndex((e) => e.id === id);

  let z;
  if (where === "front") z = nextZ(page.slug);
  else if (where === "back") z = Math.max(0, (order[0].z || 0) - 10);
  else if (where === "forward") {
    const above = order[at + 1];
    if (!above) return;
    z = (above.z || 0) + 1;
  } else {
    const below = order[at - 1];
    if (!below) return;
    z = Math.max(0, (below.z || 0) - 1);
  }
  setElement(id, { z: Math.min(kit.limits.max_z, z) });
  render();
}

/* Clamping mirrors the server exactly: an element may hang off the trim — that
   is how a full bleed is made — but at least MIN_ON_PAGE millimetres must stay
   on the card, or it becomes invisible and unselectable. */

function clampX(x, w) {
  return Math.min(template.width_mm - MIN_ON_PAGE, Math.max(MIN_ON_PAGE - w, x));
}

function clampY(y, h) {
  return Math.min(template.height_mm - MIN_ON_PAGE, Math.max(MIN_ON_PAGE - h, y));
}

function clampSize(kind, w, h) {
  const min = kit.limits.min_element_mm[kind] || 4;
  return {
    w: Math.min(template.width_mm + template.bleed_mm * 2, Math.max(min, w)),
    h: Math.min(template.height_mm + template.bleed_mm * 2, Math.max(min, h)),
  };
}

/* --- Edit targets ---------------------------------------------------------
   The fields panel edits whatever is selected without knowing whether it is a
   template slot or a free element. A target is that difference, boxed up: the
   panel asks for constraints and a setter, and gets the right ones.
   ------------------------------------------------------------------------- */

function targetFor(sel) {
  if (!sel) return null;

  if (sel.kind === "zone") {
    const { zone } = zoneOf(sel.id);
    if (!zone) return null;
    return {
      kind: zone.kind,
      constraints: zone.constraints || {},
      placeholder: zone.placeholder || "",
      rotation: zone.rotation || 0,
      free: false,
      get: () => itemFor(zone.id),
      set: (patch, opts) => setItem(zone.id, patch, opts),
      remove: () => clearItem(zone.id),
    };
  }

  const { element } = elementFor(sel.id);
  if (!element) return null;
  return {
    kind: element.kind,
    // A free element answers to the kit's own limits: there is no template
    // author to have narrowed them.
    constraints: {},
    placeholder: "",
    rotation: element.rotation || 0,
    free: true,
    element,
    get: () => elementFor(sel.id).element,
    set: (patch, opts) => setElement(sel.id, patch, opts),
    remove: () => removeElement(sel.id),
  };
}

function undo() {
  if (!state.history.length) return;
  state.future.push(clone(state.doc));
  state.doc = state.history.pop();
  state.dirty = true;
  render();
  updateHistoryButtons();
  scheduleSave();
}

function redo() {
  if (!state.future.length) return;
  state.history.push(clone(state.doc));
  state.doc = state.future.pop();
  state.dirty = true;
  render();
  updateHistoryButtons();
  scheduleSave();
}

function updateHistoryButtons() {
  el.undo.disabled = state.history.length === 0;
  el.redo.disabled = state.future.length === 0;
}

/* --- Saving --------------------------------------------------------------- */

let saveTimer = null;

function scheduleSave() {
  setSavedState("unsaved");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 900);
}

async function saveNow() {
  if (state.saving) { scheduleSave(); return; }
  state.saving = true;
  setSavedState("saving");
  try {
    const res = await fetch(`/api/cards/${template.slug}/design`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ doc: state.doc }),
    });
    const body = await res.json();
    if (!res.ok) {
      // The server is the authority on what is a valid design. Surface its
      // reason rather than pretending the save worked.
      setSavedState("error");
      toast(body.message || "That change could not be saved.");
      return;
    }
    // Adopt the server's normalised document so the editor and the stored
    // design cannot diverge (it trims text, clamps values, drops empties).
    state.doc = body.doc;
    // The server is also the authority on what still needs attention: an
    // empty box, or something too close to the trim. Kept for the preview,
    // which is where the customer approves the card.
    state.warnings = Array.isArray(body.warnings) ? body.warnings : [];
    state.dirty = false;
    setSavedState("saved");
    renderFilm();
  } catch {
    setSavedState("error");
    toast("Could not reach the server. Your changes are still here.");
  } finally {
    state.saving = false;
  }
}

function setSavedState(kind) {
  const labels = { saved: "Saved", saving: "Saving…", unsaved: "Unsaved changes", error: "Not saved" };
  el.saved.textContent = labels[kind] || "";
  el.saved.dataset.state = kind;
}

window.addEventListener("beforeunload", (e) => {
  if (!state.dirty) return;
  e.preventDefault();
  e.returnValue = "";
});

/* --- Rendering ------------------------------------------------------------ */

function mm(v) {
  return `${v}mm`;
}

/** One card page, positioned exactly as the print renderer positions it. */
function buildPage(page) {
  const node = document.createElement("div");
  node.className = "card-page ed-page";
  node.dataset.page = page.slug;
  node.style.width = mm(template.width_mm);
  node.style.height = mm(template.height_mm);
  const chosenPaper = paperHexOf(page);
  node.style.background = chosenPaper || page.background_color;
  const decor = state.doc.decor && state.doc.decor[page.slug];
  const patternStyle = decor ? paint.patternCss(kit, decor, chosenPaper || page.background_color) : "";
  if (patternStyle) node.style.cssText += ";" + patternStyle;

  // The page's *contents* are clipped — an element hanging over the trim must
  // look trimmed, as it will be. The selection frame is a sibling of that clip
  // rather than inside it, so a handle on an overhanging element stays
  // reachable instead of being cut off with the artwork.
  const clip = document.createElement("div");
  clip.className = "ed-page__clip";
  node.append(clip);

  // The design's artwork, under everything — positioned and sized exactly as
  // the print renderer does it (see server/card/render.js renderPage), so what
  // is drawn here is what prints. Dropped when the customer picks their own
  // paper: the drawing was made for its own.
  if (page.background && !chosenPaper && !patternStyle) {
    const bleed = template.bleed_mm || 3;
    const art = document.createElement("img");
    art.className = "card-art";
    art.src = page.background;
    art.alt = "";
    art.draggable = false;
    art.style.left = mm(-bleed);
    art.style.top = mm(-bleed);
    art.style.width = mm(template.width_mm + bleed * 2);
    art.style.height = mm(template.height_mm + bleed * 2);
    clip.append(art);
  }

  for (const zone of zonesOn(page.slug)) {
    const item = itemFor(zone.id);
    const z = document.createElement(page.editable ? "button" : "div");
    z.className = `card-zone cz-${zone.kind} ed-zone`;
    if (page.editable) {
      z.type = "button";
      z.dataset.zone = String(zone.id);
      z.setAttribute("aria-label",
        `${item ? "Edit" : "Add"} ${zone.kind} — ${zone.placeholder || zone.kind}`);
    }
    z.classList.toggle("is-empty", !item);
    z.classList.toggle("is-selected",
      state.sel && state.sel.kind === "zone" && state.sel.id === zone.id);
    z.style.left = mm(zone.x_mm);
    z.style.top = mm(zone.y_mm);
    z.style.width = mm(zone.w_mm);
    z.style.height = mm(zone.h_mm);
    if (zone.rotation) z.style.transform = `rotate(${zone.rotation}deg)`;

    if (item) z.append(buildItem(item));
    else if (page.editable) z.append(buildPlaceholder(zone));

    clip.append(z);
  }

  for (const element of elementsOn(page.slug)) {
    clip.append(buildElement(element, page));
  }

  // The video message QR on the back, placed by the same rule as the print
  // renderer (server/card/render.js renderVideoBlock): what is drawn here is
  // what prints. Shown while the clip is still transcoding too — the code
  // itself is fixed at upload and does not change when the video is ready.
  if (page.slug === "back" && state.video && state.video.qr) {
    const W = template.width_mm, H = template.height_mm;
    const size = 20;
    const landscape = W > H;
    const x = landscape ? W / 2 + 8 : (W - size) / 2;
    const y = landscape ? 8 : H - 58;
    const captionW = landscape ? 40 : Math.min(W - 10, 60);
    const qr = document.createElement("img");
    qr.className = "card-video__qr";
    qr.src = state.video.qr;
    qr.alt = "";
    qr.draggable = false;
    qr.style.left = mm(x); qr.style.top = mm(y);
    qr.style.width = mm(size); qr.style.height = mm(size); qr.style.padding = mm(1);
    const cap = document.createElement("div");
    cap.className = "card-video__caption";
    cap.textContent = "Scan for a video message";
    cap.style.left = mm(landscape ? x + size + 3 : (W - captionW) / 2);
    cap.style.top = mm(landscape ? y + 4 : y + size + 2.5);
    cap.style.width = mm(captionW);
    cap.style.fontSize = mm(2.4);
    cap.style.textAlign = landscape ? "left" : "center";
    cap.style.color = template.text_ink === "white" ? "#ffffff" : "#111111";
    clip.append(qr, cap);
  }

  if (page.editable && state.sel && state.sel.kind === "el") {
    const { element } = elementFor(state.sel.id);
    if (element) node.append(buildFrame(element));
  }
  return node;
}

/** The paper the customer chose for this page, or null for the template's own. */
function paperHexOf(page) {
  const id = state.doc.backgrounds && state.doc.backgrounds[page.slug];
  if (typeof id === "string" && /^#[0-9a-f]{6}$/i.test(id)) return id.toLowerCase();
  const found = kit.papers.find((p) => p.id === id);
  return found ? found.hex : null;
}

/**
 * One free element, plus its handles when selected.
 *
 * A div rather than a button: an element is dragged, and a button swallows
 * pointer gestures into a click. Keyboard access comes from tabindex and the
 * arrow-key handling further down, so it stays reachable without a mouse.
 */
function buildElement(element, page) {
  const node = document.createElement("div");
  node.className = `card-el ce-${element.kind} ed-el`;
  node.dataset.el = element.id;
  node.style.left = mm(element.x_mm);
  node.style.top = mm(element.y_mm);
  node.style.width = mm(element.w_mm);
  node.style.height = mm(element.h_mm);
  node.style.zIndex = String(element.z || 0);
  if (element.rotation) node.style.transform = `rotate(${element.rotation}deg)`;

  const selected = state.sel && state.sel.kind === "el" && state.sel.id === element.id;
  node.classList.toggle("is-selected", Boolean(selected));
  node.classList.toggle("is-pen", Boolean(selected && element.kind === "draw" && state.pen));
  const extra = paint.elementExtraStyle(element);
  if (extra) node.style.cssText += ";" + extra;

  if (page.editable) {
    node.tabIndex = 0;
    node.setAttribute("role", "button");
    node.setAttribute("aria-label", describeElement(element));
  }

  const empty = (element.kind === "text" && !element.text)
    || (element.kind === "photo" && !element.upload)
    || (element.kind === "qr" && !element.url);
  // An empty drawing is not a placeholder: it is a canvas, drawn straight on.
  node.classList.toggle("is-empty", empty);

  // Same structure the print renderer emits, so one stylesheet governs both.
  const body = document.createElement("div");
  body.className = "card-el__body";
  body.append(empty ? buildElementPlaceholder(element) : buildItem(element, { free: true }));
  node.append(body);

  return node;
}

/**
 * The selection frame: outline and handles for the selected element.
 *
 * Drawn as its own node above every element rather than inside the selected
 * one, because a handle inside an element sits in that element's stacking
 * context — so anything stacked higher covers its corners and swallows the
 * press. The frame mirrors the element's box and rotation exactly, so the
 * handles still turn with it and resize along its own edges.
 */
function buildFrame(element) {
  const frame = document.createElement("div");
  frame.className = "ed-frame";
  frame.dataset.frameFor = element.id;
  frame.style.left = mm(element.x_mm);
  frame.style.top = mm(element.y_mm);
  frame.style.width = mm(element.w_mm);
  frame.style.height = mm(element.h_mm);
  if (element.rotation) frame.style.transform = `rotate(${element.rotation}deg)`;

  for (const dir of ["nw", "ne", "se", "sw"]) {
    const h = document.createElement("span");
    h.className = `ed-handle ed-handle--${dir}`;
    h.dataset.handle = dir;
    h.dataset.el = element.id;
    frame.append(h);
  }

  const rot = document.createElement("span");
  // The turn handle normally sits above the element. Near the top of the card
  // there is no room — the page clips it — so it drops below, where there is.
  const tight = element.y_mm < 10;
  rot.className = `ed-handle ed-handle--rotate${tight ? " ed-handle--rotate-below" : ""}`;
  rot.dataset.handle = "rotate";
  rot.dataset.el = element.id;
  rot.title = "Turn";
  frame.append(rot);

  return frame;
}

function describeElement(element) {
  const what = { text: "Text", photo: "Photo", sticker: "Sticker", shape: "Shape",
                 draw: "Drawing", qr: "QR code" }[element.kind];
  const detail = element.kind === "text"
    ? (element.text ? `"${element.text.slice(0, 30)}"` : "empty")
    : element.kind === "sticker" ? element.sticker
    : element.kind === "shape" ? element.shape
    : element.kind === "draw" ? `${(element.strokes || []).length} strokes`
    : element.kind === "qr" ? (element.url || "no link")
    : (element.upload ? "added" : "empty");
  return `${what} box, ${detail}. Arrow keys move it.`;
}

function buildElementPlaceholder(element) {
  const s = document.createElement("span");
  s.className = "ed-ph ed-ph--el";
  const labels = { text: "Type your words", photo: "Choose a photo", qr: "Paste a link" };
  s.innerHTML = `<span class="ed-ph__plus" aria-hidden="true">+</span>`
    + `<span class="ed-ph__label"></span>`;
  s.querySelector(".ed-ph__label").textContent = labels[element.kind] || "Pick one";
  return s;
}

/**
 * The thing inside a zone or element. Styles and markup come from card-paint,
 * the module the print renderer uses, so a text effect or a photo mask is the
 * same code path on screen and at 300dpi.
 */
function buildItem(item, { free = false } = {}) {
  if (item.kind === "text") {
    const d = document.createElement("div");
    d.className = "cz-item--text";
    d.style.cssText = paint.textStyle(kit, item);
    d.innerHTML = paint.textHtml(kit, item);
    return d;
  }
  if (item.kind === "photo") {
    const frame = document.createElement("span");
    frame.className = "cz-frame";
    frame.style.cssText = paint.photoFrameStyle(kit, item);
    const inner = document.createElement("span");
    inner.className = "cz-frame__in";
    inner.style.cssText = paint.photoInnerStyle(kit, item);
    const img = document.createElement("img");
    img.className = "cz-item--photo";
    // An element can exist before its photo does; buildElement draws a
    // placeholder in that case, so this is only reached once there is one.
    img.alt = "";
    img.src = `/cards/upload/${item.upload}`;
    img.style.cssText = paint.photoStyle(kit, item);
    inner.append(img);
    frame.append(inner);
    return frame;
  }
  if (item.kind === "shape") {
    const wrap = document.createElement("span");
    wrap.className = "cz-shape-wrap";
    wrap.innerHTML = paint.shapeSvg(kit, item);
    return wrap.firstElementChild;
  }
  if (item.kind === "draw") {
    const wrap = document.createElement("span");
    wrap.className = "cz-draw-wrap";
    wrap.innerHTML = paint.drawSvg(kit, item);
    return wrap.firstElementChild;
  }
  if (item.kind === "qr") {
    const box = document.createElement("span");
    box.className = "cz-item--qr";
    box.style.padding = mm(1);
    const img = document.createElement("img");
    img.alt = "";
    img.src = `/api/qr?u=${encodeURIComponent(item.url)}&c=${encodeURIComponent(paint.colorHex(kit, item.color))}`;
    box.append(img);
    if (item.label) {
      const cap = document.createElement("span");
      cap.className = "cz-qr__label";
      cap.style.fontSize = mm(2.4);
      cap.style.color = paint.colorHex(kit, item.color);
      cap.textContent = item.label;
      box.append(cap);
    }
    return box;
  }
  const img = document.createElement("img");
  img.className = "cz-item--sticker";
  img.alt = "";
  img.src = `/img/stickers/${item.sticker}.svg`;
  // A slot sticker carries its own tilt and scale. A free element is turned
  // and sized by its wrapper, so repeating them here would compound the
  // rotation — the same rule the print renderer follows.
  if (!free) img.style.transform = `rotate(${item.rotation}deg) scale(${item.scale})`;
  else img.style.cssText = paint.stickerStyle(item);
  return img;
}

function buildPlaceholder(zone) {
  const s = document.createElement("span");
  s.className = "ed-ph";
  const labels = { text: "Add text", photo: "Add photo", sticker: "Add sticker" };
  s.innerHTML = `<span class="ed-ph__plus" aria-hidden="true">+</span>` +
    `<span class="ed-ph__label"></span>`;
  s.querySelector(".ed-ph__label").textContent = zone.placeholder || labels[zone.kind];
  return s;
}

/**
 * Grow a text element so its words fit inside it.
 *
 * Text is clipped to its box by the renderer, which is what stops a long
 * message running over the rest of the card — but that means a box left too
 * short silently loses its last line, on screen and in print alike. Rather
 * than warn about it, the box follows its content: the height is measured
 * from the *rendered* text, using the same stylesheet the print render uses,
 * so what fits here fits there.
 *
 * Only ever grows. Shrinking as someone deletes a word would make the box
 * jump about while they type, and a deliberately tall box is a legitimate
 * thing to want.
 */
function growTextToFit(id) {
  const { element } = elementFor(id);
  if (!element || element.kind !== "text" || !element.text) return;

  const host = el.pages.querySelector(`[data-el="${id}"]`);
  const node = host && host.querySelector(".cz-item--text");
  if (!node) return;

  // PX_PER_MM, not pxPerMm(). The page is drawn with a CSS transform, so
  // getBoundingClientRect reports *visual* pixels while scrollHeight reports
  // *layout* pixels — dividing one by the other is wrong by exactly the zoom
  // factor, which is invisible at 100% and badly wrong anywhere else. Layout
  // millimetres are a constant 96dpi, whatever the card is zoomed to.
  const needed = node.scrollHeight / PX_PER_MM;
  // A little slack, so a box is not regrown on every keystroke by a fraction
  // of a millimetre of rounding.
  if (needed <= element.h_mm + 0.5) return;

  const h = round3(Math.min(template.height_mm + template.bleed_mm * 2, needed + 0.5));

  // Written straight into the document rather than through commit(). Two
  // reasons: commit() re-renders, and this runs *from* render — so it would
  // recurse. And it is a correction derived from the text, not an edit
  // somebody made, so it has no business on the undo stack.
  const { page } = elementFor(id);
  const items = state.doc.pages[page.slug] || [];
  const i = items.findIndex((x) => isElement(x) && x.id === id);
  if (i === -1) return;
  items[i] = { ...items[i], h_mm: h, y_mm: round3(clampY(items[i].y_mm, h)) };

  host.style.height = mm(h);
  host.style.top = mm(items[i].y_mm);
  const frame = el.pages.querySelector(`[data-frame-for="${id}"]`);
  if (frame) { frame.style.height = mm(h); frame.style.top = mm(items[i].y_mm); }

  state.dirty = true;
  scheduleSave();
}

/** Scale the page to fit the stage. Layout is unchanged; only the drawn size. */
function fitStage() {
  if (!el.pages.querySelector(".ed-page")) return;

  // Read the stage's real padding rather than assuming it. clientHeight
  // *includes* padding, so the bottom-sheet gap on narrow screens is only
  // subtracted if the actual computed padding is taken off here — otherwise
  // the card is sized as though the sheet were not there and sits behind it.
  const cs = getComputedStyle(el.stage);
  const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
  const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
  const availW = Math.max(80, el.stage.clientWidth - padX);
  const availH = Math.max(80, el.stage.clientHeight - padY);

  const wPx = template.width_mm * PX_PER_MM;
  const hPx = template.height_mm * PX_PER_MM;
  const scale = Math.max(0.2, Math.min(availW / wPx, availH / hPx, 2.2));

  el.pages.style.setProperty("--ed-scale", String(scale));
  el.pages.style.width = `${wPx * scale}px`;
  el.pages.style.height = `${hPx * scale}px`;
}

function render() {
  const page = pageOf(state.page);
  el.pages.replaceChildren(buildPage(page));
  el.pages.classList.toggle("is-fixed", !page.editable);
  renderFilm();
  renderPanel();
  renderRail();
  // After the page exists, not before: the height can only be measured from
  // text the browser has actually laid out.
  for (const element of elementsOn(state.page)) {
    if (element.kind === "text") growTextToFit(element.id);
  }
  // Fit last: on a narrow screen an open panel is a bottom sheet that takes
  // space away from the stage, so the available area is only known once the
  // panel's own state is settled.
  document.body.classList.toggle("has-sheet", Boolean(state.sel) || Boolean(state.tool));
  fitStage();
}

/**
 * The rail's own state. Layouts is a toggle, so it has to show whether it is
 * on; the other tools jump to a zone and are momentary, so they never are.
 */
const PANEL_TOOLS = ["layouts", "group", "video", "background", "ideas"];

function renderRail() {
  for (const button of document.querySelectorAll(".ed-rail [data-tool]")) {
    const on = PANEL_TOOLS.includes(button.dataset.tool) && state.tool === button.dataset.tool;
    button.setAttribute("aria-pressed", String(on));
    button.classList.toggle("is-on", on);
  }
}

function renderFilm() {
  const strip = document.createElement("div");
  strip.className = "ed-film__inner";
  for (const page of template.pages) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ed-thumb";
    b.dataset.pageBtn = page.slug;
    b.setAttribute("aria-current", page.slug === state.page ? "true" : "false");

    const paper = document.createElement("span");
    paper.className = "ed-thumb__paper";
    paper.style.aspectRatio = `${template.width_mm} / ${template.height_mm}`;
    paper.style.background = page.background_color;

    // Two different things to count. A page with slots reports how many are
    // filled; a blank page has no denominator, so it reports how many pieces
    // are on it. Reporting "0/0" on a canvas someone has already filled was
    // the previous behaviour and told them nothing.
    const zoneCount = zonesOn(page.slug).length;
    const entries = state.doc.pages[page.slug] || [];
    const elements = entries.filter(isElement);
    const filledSlots = entries.length - elements.length;

    const dot = document.createElement("span");
    dot.className = "ed-thumb__count";
    if (zoneCount) {
      dot.textContent = `${filledSlots}/${zoneCount}`
        + (elements.length ? ` +${elements.length}` : "");
    } else {
      dot.textContent = elements.length ? String(elements.length) : "—";
    }

    paper.append(dot);
    const label = document.createElement("span");
    label.className = "ed-thumb__label";
    label.textContent = page.label;
    b.append(paper, label);
    strip.append(b);
  }
  el.film.replaceChildren(strip);
}

/* --- Group card panel ------------------------------------------------------
   One card, signed by many. The panel mints a signing link, shows who has
   signed, and lays the signatures onto the card. The server owns all of that
   state; this only asks for it and shows it.
   ------------------------------------------------------------------------- */

let groupState = null;   // last response from /group, or null before the first fetch
let groupBusy = false;

async function groupApi(body) {
  const url = `/api/cards/${template.slug}/group`;
  const res = body
    ? await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
                         body: JSON.stringify(body) })
    : await fetch(url);
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || "That didn't work. Try again.");
  return data;
}

async function refreshGroup() {
  try {
    groupState = await groupApi(null);
  } catch (err) {
    toast(err.message);
  }
  if (state.tool === "group") renderPanel();
}

async function groupAction(action, extra = {}) {
  if (groupBusy) return;
  groupBusy = true;
  renderPanel();
  try {
    const data = await groupApi({ action, ...extra });
    groupState = data;
    if (data.doc) {
      // Placing wrote the document server-side; adopt it exactly as a save
      // would, and show the page the signatures landed on.
      state.history.push(clone(state.doc));
      state.future.length = 0;
      state.doc = data.doc;
      state.warnings = Array.isArray(data.warnings) ? data.warnings : [];
      state.dirty = false;
      setSavedState("saved");
      if (data.page) state.page = data.page;
      updateHistoryButtons();
      toast(`${data.signatures.length} ${data.signatures.length === 1 ? "signature" : "signatures"} placed on ${pageOf(data.page)?.label || "the card"}.`);
    }
  } catch (err) {
    toast(err.message);
  } finally {
    groupBusy = false;
    render();
  }
}

function renderGroupPanel() {
  el.panel.hidden = false;
  el.panelTitle.textContent = "Group card";
  const body = document.createElement("div");
  body.className = "ed-fields ed-group";

  const intro = document.createElement("p");
  intro.className = "ed-group__intro";
  intro.textContent = "One card, everyone signs — from wherever they are. Share a link; "
    + "each person adds their name and a few words; then place them all inside the card.";
  body.append(intro);

  if (!groupState) {
    const p = document.createElement("p");
    p.className = "ed-layouts__note";
    p.textContent = "Loading…";
    body.append(p);
    el.panelBody.replaceChildren(body);
    return;
  }

  const g = groupState;
  if (!g.share_url) {
    const start = document.createElement("button");
    start.type = "button";
    start.className = "btn ed-group__btn";
    start.textContent = groupBusy ? "One moment…" : "Get a signing link";
    start.disabled = groupBusy;
    start.addEventListener("click", () => groupAction("open"));
    body.append(start);
  } else {
    const linkWrap = document.createElement("div");
    linkWrap.className = "ed-field";
    const label = document.createElement("label");
    label.textContent = g.open ? "Signing link — send it to everyone" : "Signing link (closed)";
    label.htmlFor = "ed-share-url";
    const row = document.createElement("div");
    row.className = "ed-group__row";
    const input = document.createElement("input");
    input.className = "field";
    input.id = "ed-share-url";
    input.readOnly = true;
    input.value = g.share_url;
    input.addEventListener("focus", () => input.select());
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "btn ed-group__copy";
    copy.textContent = "Copy";
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(g.share_url);
        toast("Link copied.");
      } catch {
        input.select();
        toast("Select the link and copy it.");
      }
    });
    row.append(input, copy);
    linkWrap.append(label, row);
    body.append(linkWrap);

    const share = document.createElement("a");
    share.className = "btn-text";
    share.href = `https://wa.me/?text=${encodeURIComponent(`Sign our card: ${g.share_url}`)}`;
    share.target = "_blank";
    share.rel = "noopener";
    share.textContent = "Share on WhatsApp";
    body.append(share);

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "btn-text";
    toggle.textContent = g.open ? "Close signing" : "Reopen signing";
    toggle.disabled = groupBusy;
    toggle.addEventListener("click", () => groupAction(g.open ? "close" : "open"));
    body.append(toggle);
  }

  const head = document.createElement("p");
  head.className = "ed-group__count";
  head.textContent = g.signatures.length
    ? `${g.signatures.length} of ${g.max} signed`
    : "Nobody has signed yet.";
  body.append(head);

  if (g.signatures.length) {
    const list = document.createElement("ul");
    list.className = "ed-group__list";
    for (const sig of g.signatures) {
      const li = document.createElement("li");
      const who = document.createElement("strong");
      who.textContent = sig.name;
      const what = document.createElement("span");
      what.textContent = sig.message;
      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "ed-group__rm";
      rm.setAttribute("aria-label", `Remove ${sig.name}`);
      rm.textContent = "×";
      rm.addEventListener("click", () => groupAction("remove", { id: sig.id }));
      li.append(who, what, rm);
      list.append(li);
    }
    body.append(list);

    const refresh = document.createElement("button");
    refresh.type = "button";
    refresh.className = "btn-text";
    refresh.textContent = "Check for new signatures";
    refresh.addEventListener("click", refreshGroup);
    body.append(refresh);

    const place = document.createElement("button");
    place.type = "button";
    place.className = "btn ed-group__btn";
    place.textContent = groupBusy ? "Placing…" : `Place ${g.signatures.length === 1 ? "it" : "them"} on ${pageOf(g.page)?.label || "the inside"}`;
    place.disabled = groupBusy;
    place.addEventListener("click", () => groupAction("place"));
    body.append(place);

    const note = document.createElement("p");
    note.className = "ed-layouts__note";
    note.textContent = "Placed signatures are ordinary text boxes: move them, restyle them, or place again after more people sign.";
    body.append(note);
  } else if (g.share_url) {
    const refresh = document.createElement("button");
    refresh.type = "button";
    refresh.className = "btn-text";
    refresh.textContent = "Check for new signatures";
    refresh.addEventListener("click", refreshGroup);
    body.append(refresh);
  }

  el.panelBody.replaceChildren(body);
}

/* --- Video message panel ---------------------------------------------------
   A short clip, uploaded here, transcoded by the server, played from a page
   the printed QR opens. The panel uploads, shows progress and status, and
   offers to remove it. The QR on the back page comes from state.video.
   ------------------------------------------------------------------------- */

let videoUploading = null;   // { pct } while an upload is in flight
let videoPollTimer = null;

function setVideo(v) {
  const wasQr = state.video && state.video.qr;
  state.video = v;
  // The back page only changes when the QR appears or goes.
  if (Boolean(wasQr) !== Boolean(v && v.qr) && state.page === "back") render();
  else if (state.tool === "video") renderPanel();
  renderFilm();
}

async function pollVideo() {
  clearTimeout(videoPollTimer);
  try {
    const res = await fetch(`/api/cards/${template.slug}/video`);
    const data = await res.json();
    if (res.ok) setVideo(data.video);
  } catch { /* next poll */ }
  if (state.video && state.video.status === "processing") {
    videoPollTimer = setTimeout(pollVideo, 3000);
  }
}

function uploadVideo(file) {
  const limits = boot.videoLimits || { max_bytes: 100 * 1024 * 1024, max_seconds: 60 };
  if (file.size > limits.max_bytes) {
    toast(`Videos must be under ${Math.round(limits.max_bytes / 1024 / 1024)}MB.`);
    return;
  }
  const xhr = new XMLHttpRequest();
  videoUploading = { pct: 0 };
  renderPanel();
  xhr.upload.addEventListener("progress", (e) => {
    if (e.lengthComputable) {
      videoUploading = { pct: Math.round((e.loaded / e.total) * 100) };
      const bar = el.panelBody.querySelector("[data-video-pct]");
      if (bar) { bar.style.width = `${videoUploading.pct}%`; bar.parentElement.setAttribute("aria-valuenow", videoUploading.pct); }
    }
  });
  xhr.addEventListener("load", () => {
    videoUploading = null;
    let data = {};
    try { data = JSON.parse(xhr.responseText); } catch { /* fallthrough */ }
    if (xhr.status >= 200 && xhr.status < 300) {
      setVideo(data.video);
      toast("Video received. Preparing it now — you can carry on designing.");
      pollVideo();
    } else {
      toast(data.message || "That video could not be uploaded.");
      renderPanel();
    }
  });
  xhr.addEventListener("error", () => {
    videoUploading = null;
    toast("Could not reach the server. Try again.");
    renderPanel();
  });
  xhr.open("POST", `/api/cards/${template.slug}/video`);
  xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
  xhr.setRequestHeader("X-Filename", encodeURIComponent(file.name || "video"));
  xhr.send(file);
}

async function removeVideo() {
  try {
    const res = await fetch(`/api/cards/${template.slug}/video`, { method: "DELETE" });
    if (res.ok) { setVideo(null); toast("Video removed."); }
  } catch {
    toast("Could not reach the server. Try again.");
  }
}

function renderVideoPanel() {
  el.panel.hidden = false;
  el.panelTitle.textContent = "Video message";
  const body = document.createElement("div");
  body.className = "ed-fields ed-video";
  const limits = boot.videoLimits || { max_seconds: 60, max_bytes: 100 * 1024 * 1024 };

  const intro = document.createElement("p");
  intro.className = "ed-group__intro";
  intro.textContent = `Record up to ${limits.max_seconds} seconds and add it here. A small QR code `
    + "is printed on the back of the card; whoever gets it scans the code and watches. "
    + "No app, no account, no extra charge.";
  body.append(intro);

  const v = state.video;

  if (videoUploading) {
    const wrap = document.createElement("div");
    wrap.className = "ed-video__progress";
    wrap.setAttribute("role", "progressbar");
    wrap.setAttribute("aria-valuemin", "0");
    wrap.setAttribute("aria-valuemax", "100");
    wrap.setAttribute("aria-valuenow", String(videoUploading.pct));
    const bar = document.createElement("span");
    bar.dataset.videoPct = "";
    bar.style.width = `${videoUploading.pct}%`;
    wrap.append(bar);
    const p = document.createElement("p");
    p.className = "ed-layouts__note";
    p.textContent = "Uploading…";
    body.append(wrap, p);
    el.panelBody.replaceChildren(body);
    return;
  }

  if (v) {
    const status = document.createElement("p");
    status.className = "ed-group__count";
    status.textContent = v.status === "ready" ? "Video ready"
      : v.status === "failed" ? "Video failed" : "Preparing video…";
    body.append(status);

    if (v.status === "ready" && v.poster) {
      const player = document.createElement("video");
      player.className = "ed-video__player";
      player.controls = true;
      player.playsInline = true;
      player.preload = "metadata";
      player.poster = v.poster;
      player.src = v.src;
      body.append(player);
    } else if (v.status === "failed") {
      const p = document.createElement("p");
      p.className = "ed-layouts__note";
      p.textContent = v.error || "That file could not be prepared. Try a different one.";
      body.append(p);
    } else {
      const p = document.createElement("p");
      p.className = "ed-layouts__note";
      p.textContent = `${v.filename} — ${Math.round(v.duration_s || 0)}s. This takes about a minute; the card can be ordered meanwhile.`;
      body.append(p);
    }

    const meta = document.createElement("p");
    meta.className = "ed-layouts__note";
    meta.textContent = "The QR code is on the back of the card. Tap Back below to see it.";
    body.append(meta);

    const row = document.createElement("div");
    row.className = "ed-video__actions";
    const replace = document.createElement("label");
    replace.className = "btn-text";
    replace.textContent = "Replace";
    const rin = document.createElement("input");
    rin.type = "file"; rin.accept = "video/*"; rin.hidden = true;
    rin.addEventListener("change", () => { if (rin.files[0]) uploadVideo(rin.files[0]); });
    replace.append(rin);
    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "btn-text ed-remove";
    rm.textContent = "Remove video";
    rm.addEventListener("click", removeVideo);
    row.append(replace, rm);
    body.append(row);
  } else {
    const pick = document.createElement("label");
    pick.className = "btn ed-group__btn ed-video__pick";
    pick.textContent = "Choose a video";
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "video/*";
    input.hidden = true;
    input.addEventListener("change", () => { if (input.files[0]) uploadVideo(input.files[0]); });
    pick.append(input);
    body.append(pick);

    const note = document.createElement("p");
    note.className = "ed-layouts__note";
    note.textContent = `MP4, MOV or WebM, under ${Math.round(limits.max_bytes / 1024 / 1024)}MB. Filmed on a phone is perfect.`;
    body.append(note);
  }

  el.panelBody.replaceChildren(body);
}

/* --- Panel ---------------------------------------------------------------- */

/**
 * The layout chooser for the current page.
 *
 * Each option draws the arrangement itself at the card's own aspect ratio —
 * blocks in the zones' millimetre positions, shaded by kind. A name like
 * "photo above, words below" describes an arrangement far less well than the
 * arrangement does.
 */
function renderLayoutPanel() {
  const page = pageOf(state.page);
  const options = page.layouts || [];
  el.panel.hidden = false;
  el.panelTitle.textContent = "Layouts";

  const body = document.createElement("div");
  body.className = "ed-layouts";

  if (!page.editable || options.length < 2) {
    const note = document.createElement("p");
    note.className = "ed-layouts__note";
    note.textContent = options.length < 2
      ? `${page.label} has one arrangement.`
      : `${page.label} is not editable.`;
    body.append(note);
  }

  const active = layoutOn(state.page).slug;

  for (const layout of options) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ed-layout" + (layout.slug === active ? " is-on" : "");
    button.setAttribute("aria-pressed", String(layout.slug === active));
    button.disabled = !page.editable;

    const paper = document.createElement("span");
    paper.className = "ed-layout__paper";
    paper.style.aspectRatio = `${template.width_mm} / ${template.height_mm}`;
    paper.style.background = page.background_color;

    for (const zone of layout.zones) {
      const block = document.createElement("span");
      block.className = `ed-layout__zone ed-layout__zone--${zone.kind}`;
      // Percentages of the page, so the preview holds at any size.
      block.style.left = `${(zone.x_mm / template.width_mm) * 100}%`;
      block.style.top = `${(zone.y_mm / template.height_mm) * 100}%`;
      block.style.width = `${(zone.w_mm / template.width_mm) * 100}%`;
      block.style.height = `${(zone.h_mm / template.height_mm) * 100}%`;
      paper.append(block);
    }

    const label = document.createElement("span");
    label.className = "ed-layout__label";
    label.textContent = layout.label;

    const count = document.createElement("span");
    count.className = "ed-layout__count";
    count.textContent = layout.zones.length
      ? `${layout.zones.length} spot${layout.zones.length === 1 ? "" : "s"}`
      : "empty";

    button.append(paper, label, count);
    button.addEventListener("click", () => setLayout(state.page, layout.slug));
    body.append(button);
  }

  const wrap = document.createElement("div");
  wrap.className = "ed-fields";
  wrap.append(body);
  if (page.editable) wrap.append(field("Paper", paperSwatches(page)));

  el.panelBody.replaceChildren(wrap);
}

function renderPanel() {
  if (state.tool === "layouts") { renderLayoutPanel(); return; }
  if (state.tool === "group") { renderGroupPanel(); return; }
  if (state.tool === "video") { renderVideoPanel(); return; }
  if (state.tool === "background") { renderBackgroundPanel(); return; }
  if (state.tool === "ideas") { renderIdeasPanel(); return; }
  const target = targetFor(state.sel);
  if (!target) {
    el.panel.hidden = true;
    el.panelBody.replaceChildren();
    return;
  }

  el.panel.hidden = false;
  const titles = { text: "Text", photo: "Photo", sticker: "Sticker", shape: "Shape",
                   draw: "Drawing", qr: "QR link" };
  el.panelTitle.textContent = target.free ? `${titles[target.kind]}` : titles[target.kind];

  const body = document.createElement("div");
  body.className = "ed-fields";
  if (target.kind === "text") body.append(...textFields(target));
  if (target.kind === "photo") body.append(...photoFields(target));
  if (target.kind === "sticker") body.append(...stickerFields(target));
  if (target.kind === "shape") body.append(...shapeFields(target));
  if (target.kind === "draw") body.append(...drawFields(target));
  if (target.kind === "qr") body.append(...qrFields(target));

  // A free element can be moved, turned, restacked and copied; a slot can only
  // be filled or emptied, because the template decided where it sits.
  if (target.free) body.append(...elementControls(target));

  if (target.get()) {
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn-text ed-remove";
    remove.textContent = target.free ? "Delete" : "Remove";
    remove.addEventListener("click", () => { target.remove(); });
    body.append(remove);
  }
  el.panelBody.replaceChildren(body);
}

function field(label, control) {
  const wrap = document.createElement("label");
  wrap.className = "ed-field";
  const s = document.createElement("span");
  s.className = "ed-field__label";
  s.textContent = label;
  wrap.append(s, control);
  return wrap;
}

/**
 * The controls a free element has and a template slot does not: where it sits
 * in the stack, a copy of it, and a tilt it can be typed rather than dragged.
 */
function elementControls(target) {
  const element = target.element;
  const out = [];

  const rot = document.createElement("input");
  rot.type = "range";
  rot.className = "ed-range";
  const [lo, hi] = kit.limits.free_rotation_range;
  rot.min = String(lo);
  rot.max = String(hi);
  rot.step = "1";
  rot.value = String(element.rotation || 0);
  rot.addEventListener("input", () =>
    target.set({ rotation: Number(rot.value) }, { rerender: false, coalesce: true }));
  rot.addEventListener("change", () => { endCoalesce(); render(); scheduleSave(); });
  out.push(field("Turn", rot));

  const layers = document.createElement("div");
  layers.className = "ed-segment";
  for (const [where, label] of [["back", "Back"], ["backward", "&darr;"],
                                ["forward", "&uarr;"], ["front", "Front"]]) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ed-seg";
    b.innerHTML = label;
    b.title = { back: "Send to back", backward: "Send backward",
                forward: "Bring forward", front: "Bring to front" }[where];
    b.addEventListener("click", () => layerElement(element.id, where));
    layers.append(b);
  }
  out.push(field("Stacking", layers));

  const opacity = document.createElement("input");
  opacity.type = "range";
  opacity.className = "ed-range";
  const [loO, hiO] = kit.limits.opacity_range || [0.1, 1];
  opacity.min = String(loO); opacity.max = String(hiO); opacity.step = "0.05";
  opacity.value = String(element.opacity ?? 1);
  opacity.addEventListener("input", () =>
    target.set({ opacity: Number(opacity.value) }, { rerender: false, coalesce: true }));
  opacity.addEventListener("change", () => { endCoalesce(); render(); scheduleSave(); });
  out.push(field("See-through", opacity));

  const place = document.createElement("div");
  place.className = "ed-segment";
  for (const [where, label, title] of [["h", "&harr;", "Centre across"], ["v", "&varr;", "Centre up and down"],
                                       ["both", "&#8982;", "Centre on the page"], ["fill", "&#9974;", "Fill the page"]]) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ed-seg";
    b.innerHTML = label;
    b.title = title;
    b.addEventListener("click", () => placeElement(element.id, where));
    place.append(b);
  }
  out.push(field("Place", place));

  const dup = document.createElement("button");
  dup.type = "button";
  dup.className = "btn-text";
  dup.textContent = "Make a copy";
  dup.addEventListener("click", () => duplicateElement(element.id));
  out.push(field("Copy", dup));

  return out;
}

/** Snap an element to the page: centred one way or both, or stretched to bleed. */
function placeElement(id, where) {
  const { element } = elementFor(id);
  if (!element) return;
  const bleed = template.bleed_mm || 3;
  if (where === "fill") {
    setElement(id, { x_mm: -bleed, y_mm: -bleed, w_mm: template.width_mm + bleed * 2,
                     h_mm: template.height_mm + bleed * 2, rotation: 0 });
    return;
  }
  const patch = {};
  if (where === "h" || where === "both") patch.x_mm = round3((template.width_mm - element.w_mm) / 2);
  if (where === "v" || where === "both") patch.y_mm = round3((template.height_mm - element.h_mm) / 2);
  setElement(id, patch);
}

/** A colour chooser: the palette as swatches plus a picker for any other hex. */
function colorChooser(current, onPick, { allowNone = false, noneLabel = "None" } = {}) {
  const wrap = document.createElement("div");
  wrap.className = "ed-swatches";
  if (allowNone) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ed-swatch ed-swatch--none";
    b.title = noneLabel;
    b.setAttribute("aria-label", noneLabel);
    b.setAttribute("aria-pressed", String(current === "none"));
    b.addEventListener("click", () => onPick("none"));
    wrap.append(b);
  }
  for (const c of kit.colors) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ed-swatch";
    b.style.background = c.hex;
    b.title = c.label;
    b.setAttribute("aria-label", c.label);
    b.setAttribute("aria-pressed", String(current === c.id || current === c.hex));
    b.addEventListener("click", () => onPick(c.id));
    wrap.append(b);
  }
  const custom = document.createElement("label");
  custom.className = "ed-swatch ed-swatch--custom";
  custom.title = "Any colour";
  const isCustom = typeof current === "string" && /^#[0-9a-f]{6}$/i.test(current)
    && !kit.colors.some((c) => c.hex === current.toLowerCase());
  custom.setAttribute("aria-pressed", String(isCustom));
  if (isCustom) custom.style.background = current;
  const input = document.createElement("input");
  input.type = "color";
  input.value = paint.colorHex(kit, current, "#111111");
  input.addEventListener("input", () => onPick(input.value, { live: true }));
  input.addEventListener("change", () => onPick(input.value));
  custom.append(input);
  wrap.append(custom);
  return wrap;
}

function segmented(options, current, onPick) {
  const seg = document.createElement("div");
  seg.className = "ed-segment";
  for (const [value, label, title] of options) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ed-seg";
    b.innerHTML = label;
    if (title) b.title = title;
    b.setAttribute("aria-pressed", String(current === value));
    b.addEventListener("click", () => onPick(value));
    seg.append(b);
  }
  return seg;
}

function select(options, current, onPick) {
  const sel = document.createElement("select");
  sel.className = "field";
  for (const [value, label] of options) {
    const o = document.createElement("option");
    o.value = String(value);
    o.textContent = label;
    o.selected = String(current) === String(value);
    sel.append(o);
  }
  sel.addEventListener("change", () => onPick(sel.value));
  return sel;
}

function range(min, max, step, current, onInput, onChange) {
  const r = document.createElement("input");
  r.type = "range";
  r.className = "ed-range";
  r.min = String(min); r.max = String(max); r.step = String(step);
  r.value = String(current);
  r.addEventListener("input", () => onInput(Number(r.value)));
  if (onChange) r.addEventListener("change", () => onChange(Number(r.value)));
  return r;
}

/**
 * The paper chooser, shown with the layouts because both are properties of the
 * page rather than of anything on it.
 */
function paperSwatches(page) {
  const wrap = document.createElement("div");
  wrap.className = "ed-swatches ed-swatches--paper";

  const current = (state.doc.backgrounds && state.doc.backgrounds[page.slug]) || null;

  const asIs = document.createElement("button");
  asIs.type = "button";
  asIs.className = "ed-swatch ed-swatch--default";
  asIs.style.background = page.background_color;
  asIs.title = "As designed";
  asIs.setAttribute("aria-label", "As designed");
  asIs.setAttribute("aria-pressed", String(current === null));
  asIs.addEventListener("click", () => setPaper(page.slug, null));
  wrap.append(asIs);

  for (const paper of kit.papers) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ed-swatch";
    b.style.background = paper.hex;
    b.title = paper.label;
    b.setAttribute("aria-label", paper.label);
    b.setAttribute("aria-pressed", String(current === paper.id));
    b.addEventListener("click", () => setPaper(page.slug, paper.id));
    wrap.append(b);
  }
  // Any other colour: the picker writes a hex, which the server accepts as a
  // paper exactly as it does for an element's colour.
  const custom = document.createElement("label");
  custom.className = "ed-swatch ed-swatch--custom";
  custom.title = "Any colour";
  const isCustom = typeof current === "string" && /^#/.test(current);
  custom.setAttribute("aria-pressed", String(isCustom));
  if (isCustom) custom.style.background = current;
  const input = document.createElement("input");
  input.type = "color";
  input.value = isCustom ? current : (paperHexOf(page) || page.background_color || "#ffffff");
  input.addEventListener("change", () => setPaper(page.slug, input.value.toLowerCase()));
  custom.append(input);
  wrap.append(custom);
  return wrap;
}

function setPaper(slug, id) {
  commit((doc) => {
    if (!doc.backgrounds) doc.backgrounds = {};
    doc.backgrounds[slug] = id;
  });
}

function textFields(target) {
  const item = target.get() || {};
  const max = Math.min(target.constraints.max_chars || kit.limits.max_text_chars,
                       kit.limits.max_text_chars);
  // Order matters and must match the server: model.js filters the zone's own
  // font list, so its first entry is the template author's intended default.
  // Filtering the kit instead would silently prefer whichever font happens to
  // come first in the kit, and the editor would default differently from the
  // stored design.
  const allowedFonts = (target.constraints.fonts && target.constraints.fonts.length)
    ? target.constraints.fonts.map((id) => kit.fonts.find((f) => f.id === id)).filter(Boolean)
    : kit.fonts;

  const ta = document.createElement("textarea");
  ta.className = "field ed-textarea";
  ta.rows = 4;
  ta.maxLength = max;
  ta.value = item.text || "";
  ta.placeholder = target.placeholder || "Your words";

  const count = document.createElement("span");
  count.className = "ed-count";
  const setCount = () => { count.textContent = `${ta.value.length} / ${max}`; };
  setCount();

  // Typing is coalesced: one history entry per pause, not one per keystroke,
  // so a single undo takes back a word rather than a letter.
  let typing = null;
  ta.addEventListener("input", () => {
    setCount();
    clearTimeout(typing);
    typing = setTimeout(() => {
      target.set({
        kind: "text",
        text: ta.value,
        font: item.font || allowedFonts[0].id,
        size_pt: item.size_pt || target.constraints.size_pt || allowedFonts[0].default_pt,
        // A dark design defaults its words to white, or the first thing
        // typed onto it would be black on charcoal.
        color: item.color || template.text_ink || "ink",
        align: item.align || target.constraints.align || "center",
      });
      // Keep focus and caret where the customer left them.
      const live = el.panelBody.querySelector(".ed-textarea");
      if (live) { live.focus(); live.setSelectionRange(live.value.length, live.value.length); }
    }, 420);
  });

  const fontSel = document.createElement("select");
  fontSel.className = "field";
  for (const f of allowedFonts) {
    const o = document.createElement("option");
    o.value = f.id;
    o.textContent = f.label;
    o.selected = (item.font || allowedFonts[0].id) === f.id;
    fontSel.append(o);
  }
  fontSel.addEventListener("change", () => target.set({ kind: "text", text: ta.value, font: fontSel.value }));

  const sizeSel = document.createElement("select");
  sizeSel.className = "field";
  for (const pt of kit.sizes_pt) {
    const o = document.createElement("option");
    o.value = String(pt);
    o.textContent = `${pt} pt`;
    o.selected = Number(item.size_pt || target.constraints.size_pt) === pt;
    sizeSel.append(o);
  }
  sizeSel.addEventListener("change", () =>
    target.set({ kind: "text", text: ta.value, size_pt: Number(sizeSel.value) }));

  const swatches = colorChooser(item.color || "ink", (c, o) =>
    target.set({ kind: "text", text: ta.value, color: c }, o && o.live ? { coalesce: true } : undefined));

  const aligns = document.createElement("div");
  aligns.className = "ed-segment";
  for (const a of kit.aligns) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ed-seg";
    b.textContent = a[0].toUpperCase() + a.slice(1);
    b.setAttribute("aria-pressed",
      String((item.align || target.constraints.align || "center") === a));
    b.addEventListener("click", () => target.set({ kind: "text", text: ta.value, align: a }));
    aligns.append(b);
  }

  const taWrap = field("Your words", ta);
  taWrap.append(count);

  const set = (patch) => target.set({ kind: "text", text: ta.value, ...patch });
  const style = document.createElement("div");
  style.className = "ed-segment";
  for (const [key, label, title, on] of [
    ["weight", "<b>B</b>", "Bold", item.weight === "bold"],
    ["italic", "<i>I</i>", "Italic", Boolean(item.italic)],
    ["caps", "AA", "Capitals", Boolean(item.caps)],
  ]) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ed-seg";
    b.innerHTML = label;
    b.title = title;
    b.setAttribute("aria-pressed", String(on));
    b.addEventListener("click", () => set(key === "weight"
      ? { weight: on ? "normal" : "bold" }
      : { [key]: !on }));
    style.append(b);
  }

  const spacing = select((kit.text_spacing || [0]).map((v, i) =>
    [v, ["Tight", "Normal", "Airy", "Wide", "Spaced out"][i] || `${v}em`]), item.spacing ?? 0,
    (v) => set({ spacing: Number(v) }));
  const leading = select((kit.text_leading || [1.25]).map((v, i) =>
    [v, ["Snug", "Close", "Normal", "Loose", "Double"][i] || String(v)]), item.leading ?? 1.25,
    (v) => set({ leading: Number(v) }));

  const effects = segmented((kit.text_effects || []).map((e) => [e.id, e.label]),
    item.effect || "none", (v) => set({ effect: v }));
  const out = [taWrap, field("Font", fontSel), field("Size", sizeSel), field("Style", style),
               field("Colour", swatches), field("Align", aligns),
               field("Letter spacing", spacing), field("Line spacing", leading), field("Effect", effects)];
  if (item.effect && item.effect !== "none" && item.effect !== "shadow" && item.effect !== "lift") {
    out.push(field(item.effect === "highlight" ? "Highlight colour" : "Effect colour",
      colorChooser(item.effect_color || "white", (c, o) =>
        set({ effect_color: c }), {})));
  }
  return out;
}

function photoFields(target) {
  const item = target.get() || {};
  const out = [];

  const file = document.createElement("input");
  file.type = "file";
  file.className = "field";
  file.accept = kit.upload.accept.join(",");
  file.addEventListener("change", async () => {
    const f = file.files && file.files[0];
    if (f) await uploadPhoto(f, target);
    file.value = "";
  });
  out.push(field(item.upload ? "Replace photo" : "Choose a photo", file));

  if (item.upload) {
    const up = state.uploads.get(item.upload);
    if (up && up.low_resolution) {
      const warn = document.createElement("p");
      warn.className = "ed-warn";
      warn.textContent =
        `That photo is ${up.width}x${up.height}. It may look soft in print — ` +
        `${kit.upload.recommend_px}px or more on the long edge is better.`;
      out.push(warn);
    }

    const zoom = document.createElement("input");
    zoom.type = "range";
    zoom.className = "ed-range";
    zoom.min = String(kit.limits.scale_range[0]);
    zoom.max = String(kit.limits.scale_range[1]);
    zoom.step = "0.05";
    zoom.value = String(item.scale ?? 1);
    zoom.addEventListener("input", () =>
      target.set({ kind: "photo", upload: item.upload, scale: Number(zoom.value) }));
    out.push(field("Zoom", zoom));

    for (const [axis, label] of [["offset_x", "Move across"], ["offset_y", "Move up and down"]]) {
      const r = document.createElement("input");
      r.type = "range";
      r.className = "ed-range";
      r.min = "-1"; r.max = "1"; r.step = "0.05";
      r.value = String(item[axis] ?? 0);
      r.addEventListener("input", () =>
        target.set({ kind: "photo", upload: item.upload, [axis]: Number(r.value) }));
      out.push(field(label, r));
    }

    const set = (patch, opts) => target.set({ kind: "photo", upload: item.upload, ...patch }, opts);
    const filters = document.createElement("div");
    filters.className = "ed-filters";
    for (const f of kit.photo_filters || []) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ed-filter";
      b.title = f.label;
      b.setAttribute("aria-pressed", String((item.filter || "none") === f.id));
      const th = document.createElement("img");
      th.alt = "";
      th.src = `/cards/upload/${item.upload}`;
      if (f.css) th.style.filter = f.css;
      const cap = document.createElement("span");
      cap.textContent = f.label;
      b.append(th, cap);
      b.addEventListener("click", () => set({ filter: f.id }));
      filters.append(b);
    }
    out.push(field("Look", filters));

    const masks = document.createElement("div");
    masks.className = "ed-masks";
    for (const m of kit.photo_masks || []) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ed-mask";
      b.title = m.label;
      b.setAttribute("aria-label", m.label);
      b.setAttribute("aria-pressed", String((item.mask || "none") === m.id));
      const sw = document.createElement("span");
      sw.className = "ed-mask__shape";
      const clip = paint.photoInnerStyle(kit, { mask: m.id });
      if (clip) sw.style.cssText = clip;
      b.append(sw);
      b.addEventListener("click", () => set({ mask: m.id }));
      masks.append(b);
    }
    out.push(field("Shape", masks));

    const [loB, hiB] = kit.limits.border_mm_range || [0, 6];
    out.push(field("Border", range(loB, hiB, 0.5, item.border_mm ?? 0,
      (v) => set({ border_mm: v }, { rerender: false, coalesce: true }),
      () => { endCoalesce(); render(); scheduleSave(); })));
    if (item.border_mm > 0) {
      out.push(field("Border colour", colorChooser(item.border_color || "white",
        (c) => set({ border_color: c }))));
    }

    out.push(field("Flip", segmented([[false, "As shot"], [true, "Mirrored"]], Boolean(item.flip),
      (v) => set({ flip: v }))));
  }
  return out;
}

function stickerFields(target) {
  const item = target.get() || {};
  const groups = kit.sticker_groups || [];
  const current = item.sticker && kit.stickers.find((s) => s.id === item.sticker);
  if (!state.stickerGroup) state.stickerGroup = (current && current.group) || (groups[0] && groups[0].id) || null;
  const tabs = document.createElement("div");
  tabs.className = "ed-tabs";
  for (const g of groups) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ed-tab";
    b.textContent = g.label;
    b.setAttribute("aria-pressed", String(state.stickerGroup === g.id));
    b.addEventListener("click", () => { state.stickerGroup = g.id; renderPanel(); });
    tabs.append(b);
  }
  const grid = document.createElement("div");
  grid.className = "ed-stickers";
  for (const s of kit.stickers.filter((x) => !groups.length || x.group === state.stickerGroup)) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ed-sticker-btn";
    b.title = s.label;
    b.setAttribute("aria-label", s.label);
    b.setAttribute("aria-pressed", String(item.sticker === s.id));
    const img = document.createElement("img");
    img.src = `/img/stickers/${s.id}.svg`;
    img.alt = "";
    b.append(img);
    b.addEventListener("click", () => target.set({
      kind: "sticker", sticker: s.id,
      rotation: item.rotation ?? target.rotation ?? 0, scale: item.scale ?? 1,
    }));
    grid.append(b);
  }
  const pick = field("Pick a sticker", grid);
  if (groups.length) pick.insertBefore(tabs, grid);
  const out = [pick];

  if (item.sticker && target.free) {
    out.push(field("Flip", segmented([[false, "As is"], [true, "Mirrored"]], Boolean(item.flip),
      (v) => target.set({ kind: "sticker", sticker: item.sticker, flip: v }))));
  }

  if (item.sticker && !target.free) {
    const rot = document.createElement("input");
    rot.type = "range";
    rot.className = "ed-range";
    rot.min = String(kit.limits.rotation_range[0]);
    rot.max = String(kit.limits.rotation_range[1]);
    rot.step = "1";
    rot.value = String(item.rotation ?? 0);
    rot.addEventListener("input", () =>
      target.set({ kind: "sticker", sticker: item.sticker, rotation: Number(rot.value) }));
    out.push(field("Tilt", rot));

    const sc = document.createElement("input");
    sc.type = "range";
    sc.className = "ed-range";
    sc.min = String(kit.limits.scale_range[0]);
    sc.max = String(kit.limits.scale_range[1]);
    sc.step = "0.05";
    sc.value = String(item.scale ?? 1);
    sc.addEventListener("input", () =>
      target.set({ kind: "sticker", sticker: item.sticker, scale: Number(sc.value) }));
    out.push(field("Size", sc));
  }
  return out;
}

/* --- Shapes ---------------------------------------------------------------- */

function shapeFields(target) {
  const item = target.get() || {};
  const set = (patch, opts) => target.set({ kind: "shape", shape: item.shape, ...patch }, opts);
  const grid = document.createElement("div");
  grid.className = "ed-shapes";
  for (const sh of kit.shapes || []) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ed-shape";
    b.title = sh.label;
    b.setAttribute("aria-label", sh.label);
    b.setAttribute("aria-pressed", String(item.shape === sh.id));
    b.innerHTML = paint.shapeSvg(kit, { shape: sh.id, fill: ["line", "dashed", "wave"].includes(sh.id) ? "none" : "ink",
                                        stroke: ["line", "dashed", "wave", "scallop"].includes(sh.id) ? "ink" : "none", stroke_mm: 0.8 });
    b.addEventListener("click", () => set({ shape: sh.id }));
    grid.append(b);
  }
  const isLine = ["line", "dashed", "wave"].includes(item.shape);
  const out = [field("Shape", grid)];
  if (!isLine) {
    out.push(field("Fill", colorChooser(item.fill || "rose", (c, o) => set({ fill: c }, o && o.live ? { coalesce: true } : undefined),
      { allowNone: true, noneLabel: "No fill" })));
  }
  out.push(field(isLine ? "Line colour" : "Outline", colorChooser(isLine ? (item.stroke === "none" ? item.fill : item.stroke) : (item.stroke || "none"),
    (c, o) => set({ stroke: c }, o && o.live ? { coalesce: true } : undefined),
    { allowNone: !isLine, noneLabel: "No outline" })));
  if (isLine || (item.stroke && item.stroke !== "none")) {
    const [lo, hi] = kit.limits.stroke_mm_range || [0.2, 4];
    out.push(field("Line weight", range(lo, hi, 0.1, item.stroke_mm ?? 0.6,
      (v) => set({ stroke_mm: v }, { rerender: false, coalesce: true }),
      () => { endCoalesce(); render(); scheduleSave(); })));
  }
  return out;
}

/* --- Drawing --------------------------------------------------------------- */

function drawFields(target) {
  const item = target.get() || {};
  const set = (patch, opts) => target.set({ kind: "draw", ...patch }, opts);
  const out = [];

  const mode = segmented([[true, "Draw", "Draw on the card"], [false, "Move", "Move or resize the drawing"]],
    state.pen, (v) => { state.pen = v; render(); });
  out.push(field("Pen", mode));

  const hint = document.createElement("p");
  hint.className = "ed-hint";
  hint.textContent = state.pen
    ? "Draw inside the dotted box with your finger or mouse. Switch to Move to drag or resize it."
    : "Drag the box to move it, the corners to resize. Switch to Draw to add more.";
  out.push(hint);

  out.push(field("Pen colour", colorChooser(item.color || "ink",
    (c, o) => set({ color: c }, o && o.live ? { coalesce: true } : undefined))));
  const [lo, hi] = kit.limits.stroke_mm_range || [0.2, 4];
  out.push(field("Pen width", range(lo, hi, 0.1, item.width_mm ?? 0.8,
    (v) => set({ width_mm: v }, { rerender: false, coalesce: true }),
    () => { endCoalesce(); render(); scheduleSave(); })));

  const strokes = (item.strokes || []).length;
  if (strokes) {
    const undoStroke = document.createElement("button");
    undoStroke.type = "button";
    undoStroke.className = "btn-text";
    undoStroke.textContent = `Undo last stroke (${strokes})`;
    undoStroke.addEventListener("click", () => set({ strokes: item.strokes.slice(0, -1) }));
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "btn-text";
    clear.textContent = "Clear the drawing";
    clear.addEventListener("click", () => set({ strokes: [] }));
    const row = document.createElement("div");
    row.className = "ed-row";
    row.append(undoStroke, clear);
    out.push(row);
  }
  return out;
}

/* --- QR link --------------------------------------------------------------- */

function qrFields(target) {
  const item = target.get() || {};
  const set = (patch, opts) => target.set({ kind: "qr", url: item.url || "", ...patch }, opts);

  const url = document.createElement("input");
  url.type = "url";
  url.className = "field";
  url.placeholder = "https://";
  url.value = item.url || "";
  url.maxLength = kit.limits.qr_url_max || 300;
  let typing = null;
  const apply = () => {
    const v = url.value.trim();
    let ok = "";
    try { const u = new URL(v); if (u.protocol === "https:" || u.protocol === "http:") ok = u.href; } catch { /* keep empty */ }
    if (ok !== (item.url || "")) set({ url: ok });
  };
  url.addEventListener("input", () => { clearTimeout(typing); typing = setTimeout(apply, 600); });
  url.addEventListener("change", apply);
  const urlWrap = field("Link", url);
  const hint = document.createElement("p");
  hint.className = "ed-hint";
  hint.textContent = "A playlist, a video, a photo album, your wedding site. Anyone who scans the printed card opens it.";
  urlWrap.append(hint);

  const label = document.createElement("input");
  label.type = "text";
  label.className = "field";
  label.maxLength = 40;
  label.placeholder = "Scan me";
  label.value = item.label || "";
  let typingLabel = null;
  label.addEventListener("input", () => {
    clearTimeout(typingLabel);
    typingLabel = setTimeout(() => set({ label: label.value }), 500);
  });

  return [urlWrap, field("Caption", label),
          field("Ink", colorChooser(item.color || "ink", (c) => set({ color: c })))];
}

/* --- Backdrop: paper and pattern for the page ----------------------------- */

function renderBackgroundPanel() {
  const page = pageOf(state.page);
  el.panel.hidden = false;
  el.panelTitle.textContent = "Backdrop";
  const wrap = document.createElement("div");
  wrap.className = "ed-fields";

  if (!page.editable) {
    const note = document.createElement("p");
    note.className = "ed-layouts__note";
    note.textContent = `${page.label} is not editable.`;
    wrap.append(note);
    el.panelBody.replaceChildren(wrap);
    return;
  }

  wrap.append(field("Paper", paperSwatches(page)));

  const decor = (state.doc.decor && state.doc.decor[page.slug]) || null;
  const setDecor = (patch) => commit((doc) => {
    if (!doc.decor) doc.decor = {};
    const cur = doc.decor[page.slug] || { pattern: "none", color: "ink", opacity: 0.35, angle: 160 };
    const next = { ...cur, ...patch };
    doc.decor[page.slug] = next.pattern === "none" ? null : next;
  });

  const grid = document.createElement("div");
  grid.className = "ed-patterns";
  const paper = paperHexOf(page) || page.background_color;
  const none = document.createElement("button");
  none.type = "button";
  none.className = "ed-pattern";
  none.title = "Plain";
  none.setAttribute("aria-pressed", String(!decor));
  none.style.background = paper;
  none.innerHTML = "<span>Plain</span>";
  none.addEventListener("click", () => setDecor({ pattern: "none" }));
  grid.append(none);
  for (const pt of kit.patterns || []) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ed-pattern";
    b.title = pt.label;
    b.setAttribute("aria-pressed", String(decor && decor.pattern === pt.id));
    b.style.cssText = paint.patternCss(kit, { pattern: pt.id, color: decor ? decor.color : "ink",
                                               opacity: decor ? decor.opacity : 0.35, angle: 160 }, paper);
    b.innerHTML = `<span>${pt.label}</span>`;
    b.addEventListener("click", () => setDecor({ pattern: pt.id }));
    grid.append(b);
  }
  const patternField = field("Pattern", grid);
  const note = document.createElement("p");
  note.className = "ed-hint";
  note.textContent = "A paper or a pattern replaces the design's own artwork on this side.";
  patternField.append(note);
  wrap.append(patternField);

  if (decor) {
    wrap.append(field("Pattern colour", colorChooser(decor.color, (c) => setDecor({ color: c }))));
    if (decor.pattern !== "gradient") {
      wrap.append(field("Strength", range(0.05, 1, 0.05, decor.opacity,
        (v) => commit((doc) => { doc.decor[page.slug] = { ...doc.decor[page.slug], opacity: v }; }, { rerender: false, coalesce: true }),
        () => { endCoalesce(); render(); scheduleSave(); })));
    } else {
      wrap.append(field("Direction", range(0, 359, 1, decor.angle ?? 160,
        (v) => commit((doc) => { doc.decor[page.slug] = { ...doc.decor[page.slug], angle: v }; }, { rerender: false, coalesce: true }),
        () => { endCoalesce(); render(); scheduleSave(); })));
    }
  }
  el.panelBody.replaceChildren(wrap);
}

/* --- Ideas: message starters ----------------------------------------------- */

function renderIdeasPanel() {
  el.panel.hidden = false;
  el.panelTitle.textContent = "Message ideas";
  const wrap = document.createElement("div");
  wrap.className = "ed-fields";

  if (!ideas.length) {
    wrap.append(Object.assign(document.createElement("p"), { className: "ed-hint", textContent: "No ideas loaded." }));
    el.panelBody.replaceChildren(wrap);
    return;
  }
  if (!state.ideaGroup) {
    // Open on the group that matches the card's occasion when there is one.
    const occ = [template.occasion, ...(template.categories || []).map((c) => c.slug || c)].filter(Boolean);
    state.ideaGroup = (ideas.find((g) => occ.includes(g.id)) || ideas[0]).id;
  }
  const pick = select(ideas.map((g) => [g.id, g.label]), state.ideaGroup,
    (v) => { state.ideaGroup = v; renderPanel(); });
  wrap.append(field("Occasion", pick));

  const hint = document.createElement("p");
  hint.className = "ed-hint";
  hint.textContent = "Tap a line to add it to the card as a new text box, then make it your own.";
  wrap.append(hint);

  const list = document.createElement("div");
  list.className = "ed-ideas";
  const group = ideas.find((g) => g.id === state.ideaGroup) || ideas[0];
  for (const line of group.lines) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ed-idea";
    b.textContent = line;
    b.addEventListener("click", () => {
      const page = pageOf(state.page);
      if (!page.editable) { toast(`${page.label} cannot be changed.`); return; }
      const w = Math.min(template.width_mm - 16, 80);
      const id = addElement("text", {
        text: line, w_mm: w, h_mm: 24, x_mm: round3((template.width_mm - w) / 2),
        font: "caveat", size_pt: 22,
      });
      if (id) { state.tool = null; render(); }
    });
    list.append(b);
  }
  wrap.append(list);
  el.panelBody.replaceChildren(wrap);
}

/* --- Direct manipulation --------------------------------------------------
   Drag to move, corners to resize, the top handle to turn.

   Everything is computed in *millimetres*: the pointer moves in CSS pixels,
   which are divided by the stage's current scale to get millimetres, and the
   document only ever stores millimetres. That is why the card can be zoomed
   to any size without the geometry meaning something different — and why a
   drag on screen lands in the same place at 300dpi.
   ------------------------------------------------------------------------- */

/** CSS pixels per millimetre, at the page's current drawn size. */
function pxPerMm() {
  const node = el.pages.querySelector(".ed-page");
  if (!node) return 1;
  return node.getBoundingClientRect().width / template.width_mm;
}

/**
 * Rotate a pointer delta into the element's own frame.
 *
 * A tilted element must resize along its own edges, not the screen's, or
 * dragging its corner would shear the box in a way nobody expects.
 */
function toLocal(dx, dy, degrees) {
  const r = (-degrees * Math.PI) / 180;
  return { dx: dx * Math.cos(r) - dy * Math.sin(r), dy: dx * Math.sin(r) + dy * Math.cos(r) };
}

const SNAP_MM = 1.5;

/**
 * Pull an edge to the page's centre lines and safe margin when it is close.
 *
 * Snapping is on position only, never on size, and the threshold is in
 * millimetres so it does not get looser as the card is zoomed in.
 */
function snap(value, candidates) {
  for (const c of candidates) {
    if (Math.abs(value - c) <= SNAP_MM) return c;
  }
  return value;
}

let drag = null;

function beginDrag(e, mode, id) {
  const { element } = elementFor(id);
  if (!element) return;
  const page = pageOf(state.page);
  if (!page.editable) return;

  drag = {
    mode, id,
    startX: e.clientX,
    startY: e.clientY,
    from: clone(element),
    scale: pxPerMm(),
    moved: false,
  };
  // Pointer capture keeps the gesture alive when the cursor leaves the
  // element, which it does immediately on any fast drag.
  e.target.setPointerCapture?.(e.pointerId);
  e.preventDefault();
  document.body.classList.add("is-dragging");
}

function moveDrag(e) {
  if (!drag) return;
  const dxPx = e.clientX - drag.startX;
  const dyPx = e.clientY - drag.startY;
  if (!drag.moved && Math.hypot(dxPx, dyPx) < 2) return; // ignore a shaky click
  drag.moved = true;

  const dx = dxPx / drag.scale;
  const dy = dyPx / drag.scale;
  const from = drag.from;

  if (drag.mode === "move") {
    const centreX = template.width_mm / 2;
    const centreY = template.height_mm / 2;
    const safe = template.safe_mm || 0;

    let x = from.x_mm + dx;
    let y = from.y_mm + dy;
    // Snap the left edge, the centre and the right edge, so an element can be
    // centred or aligned to the margin without fighting the pointer.
    x = snapEdge(x, from.w_mm, [safe, centreX - from.w_mm / 2, template.width_mm - safe - from.w_mm]);
    y = snapEdge(y, from.h_mm, [safe, centreY - from.h_mm / 2, template.height_mm - safe - from.h_mm]);

    setElement(drag.id, {
      x_mm: round3(clampX(x, from.w_mm)),
      y_mm: round3(clampY(y, from.h_mm)),
    }, { rerender: false, coalesce: true });
    paintDrag();
    return;
  }

  if (drag.mode === "rotate") {
    const node = el.pages.querySelector(`[data-el="${drag.id}"]`);
    if (!node) return;
    const box = node.getBoundingClientRect();
    const cx = box.left + box.width / 2;
    const cy = box.top + box.height / 2;
    const angle = (Math.atan2(e.clientY - cy, e.clientX - cx) * 180) / Math.PI + 90;
    // Shift gives free rotation; without it, settle on 15-degree steps, which
    // is what makes a deliberately straight or square tilt achievable.
    const stepped = e.shiftKey ? angle : Math.round(angle / 15) * 15;
    const [lo, hi] = kit.limits.free_rotation_range;
    setElement(drag.id, {
      rotation: round3(Math.min(hi, Math.max(lo, normalizeAngle(stepped)))),
    }, { rerender: false, coalesce: true });
    paintDrag();
    return;
  }

  // A corner. The dragged corner moves and the opposite one stays put, in the
  // element's own rotated frame.
  const local = toLocal(dx, dy, from.rotation || 0);
  const dir = drag.mode;
  const west = dir === "nw" || dir === "sw";
  const north = dir === "nw" || dir === "ne";

  let w = from.w_mm + (west ? -local.dx : local.dx);
  let h = from.h_mm + (north ? -local.dy : local.dy);

  // A sticker is square by nature, so its corners keep the aspect ratio.
  // Shift asks for the same on anything else.
  if (from.kind === "sticker" || e.shiftKey) {
    const ratio = from.w_mm / from.h_mm;
    if (Math.abs(w - from.w_mm) > Math.abs(h - from.h_mm)) h = w / ratio;
    else w = h * ratio;
  }

  const size = clampSize(from.kind, w, h);
  // Keep the opposite corner still: the box grows away from it, and the
  // correction has to be applied in the rotated frame too.
  const shift = toLocal(0, 0, 0);
  const growX = size.w - from.w_mm;
  const growY = size.h - from.h_mm;
  const back = unrotate(west ? -growX : 0, north ? -growY : 0, from.rotation || 0);
  shift.dx = back.dx;
  shift.dy = back.dy;

  setElement(drag.id, {
    w_mm: round3(size.w),
    h_mm: round3(size.h),
    x_mm: round3(clampX(from.x_mm + shift.dx, size.w)),
    y_mm: round3(clampY(from.y_mm + shift.dy, size.h)),
  }, { rerender: false, coalesce: true });
  paintDrag();
}

/** Inverse of toLocal: an offset in the element's frame back into the page's. */
function unrotate(dx, dy, degrees) {
  const r = (degrees * Math.PI) / 180;
  return { dx: dx * Math.cos(r) - dy * Math.sin(r), dy: dx * Math.sin(r) + dy * Math.cos(r) };
}

function normalizeAngle(a) {
  let x = a % 360;
  if (x > 180) x -= 360;
  if (x < -180) x += 360;
  return x;
}

/**
 * Snap an edge, its centre or its far edge, whichever is closest.
 * Returns a left/top value, so each candidate is expressed as one.
 */
function snapEdge(value, size, candidates) {
  return snap(value, candidates);
}

/**
 * Repaint the dragged element only.
 *
 * A full render on every pointer move would rebuild the page, the filmstrip
 * and the panel forty times a second and lose the textarea's focus; this
 * writes the four properties that changed.
 */
function paintDrag() {
  if (!drag) return;
  const { element } = elementFor(drag.id);
  const node = el.pages.querySelector(`[data-el="${drag.id}"]`);
  if (!element || !node) return;
  node.style.left = mm(element.x_mm);
  node.style.top = mm(element.y_mm);
  node.style.width = mm(element.w_mm);
  node.style.height = mm(element.h_mm);
  node.style.transform = element.rotation ? `rotate(${element.rotation}deg)` : "";

  const frame = el.pages.querySelector(`[data-frame-for="${drag.id}"]`);
  if (frame) {
    frame.style.left = mm(element.x_mm);
    frame.style.top = mm(element.y_mm);
    frame.style.width = mm(element.w_mm);
    frame.style.height = mm(element.h_mm);
    frame.style.transform = element.rotation ? `rotate(${element.rotation}deg)` : "";
  }
  showGuides(element);
}

function endDrag() {
  if (!drag) return;
  const wasMove = drag.moved;
  drag = null;
  document.body.classList.remove("is-dragging");
  hideGuides();
  // One history entry per gesture: the coalescing above kept the whole drag as
  // a single edit, so this is where it becomes final.
  endCoalesce();
  if (wasMove) { render(); scheduleSave(); }
}

/* --- Pen strokes -------------------------------------------------------------
   Drawing on a draw element. Points are recorded in thousandths of the
   element's box, in its own (unrotated) frame, and painted straight into the
   element's SVG as the pointer moves; the stroke joins the document once the
   pointer lifts, as one undoable edit.
   ------------------------------------------------------------------------- */

let pen = null;

function penPoint(e) {
  const { element } = elementFor(pen.id);
  const host = el.pages.querySelector(`[data-el="${pen.id}"]`);
  if (!element || !host) return null;
  const r = host.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  // Undo the element's rotation about its centre, then measure against its
  // unrotated size, so a stroke drawn on a tilted box lands where the finger was.
  const { dx: lx, dy: ly } = toLocal(e.clientX - cx, e.clientY - cy, element.rotation || 0);
  const w = element.w_mm * pen.scale;
  const h = element.h_mm * pen.scale;
  return [Math.round(((lx + w / 2) / w) * 1000), Math.round(((ly + h / 2) / h) * 1000)];
}

function beginPen(e, id) {
  const { element } = elementFor(id);
  if (!element || element.kind !== "draw") return;
  const max = kit.limits.max_draw_strokes || 80;
  if ((element.strokes || []).length >= max) { toast(`That drawing has as many strokes as it can hold (${max}).`); return; }
  pen = { id, scale: pxPerMm(), points: [], path: null };
  const pt = penPoint(e);
  if (!pt) { pen = null; return; }
  pen.points.push(pt);
  // A live path inside the element's own SVG, styled like the committed ones.
  const svg = el.pages.querySelector(`[data-el="${id}"] svg.cz-item--draw`);
  if (svg) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", paint.colorHex(kit, element.color));
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    path.setAttribute("vector-effect", "non-scaling-stroke");
    path.style.strokeWidth = mm(element.width_mm || 0.8);
    path.setAttribute("d", `M${pt[0]} ${pt[1]}L${pt[0]} ${pt[1]}`);
    svg.append(path);
    pen.path = path;
  }
  e.target.setPointerCapture?.(e.pointerId);
  e.preventDefault();
  document.body.classList.add("is-drawing");
}

function movePen(e) {
  if (!pen) return;
  const pt = penPoint(e);
  if (!pt) return;
  const last = pen.points[pen.points.length - 1];
  // Skip points that have not moved a thousandth; a still finger fires plenty.
  if (last && Math.abs(last[0] - pt[0]) < 3 && Math.abs(last[1] - pt[1]) < 3) return;
  const maxPts = kit.limits.max_draw_points || 600;
  if (pen.points.length >= maxPts) return;
  pen.points.push(pt);
  if (pen.path) pen.path.setAttribute("d", `M${pen.points.map((p) => `${p[0]} ${p[1]}`).join("L")}`);
}

function endPen() {
  if (!pen) return;
  const { id, points } = pen;
  pen = null;
  document.body.classList.remove("is-drawing");
  if (!points.length) return;
  const { element } = elementFor(id);
  if (!element) return;
  setElement(id, { strokes: [...(element.strokes || []), points] });
}

/* --- Alignment guides ----------------------------------------------------- */

function showGuides(element) {
  const page = el.pages.querySelector(".ed-page");
  if (!page) return;
  let layer = page.querySelector(".ed-guides");
  if (!layer) {
    layer = document.createElement("div");
    layer.className = "ed-guides";
    page.append(layer);
  }
  const centreX = template.width_mm / 2;
  const centreY = template.height_mm / 2;
  const onX = Math.abs(element.x_mm + element.w_mm / 2 - centreX) < 0.05;
  const onY = Math.abs(element.y_mm + element.h_mm / 2 - centreY) < 0.05;
  layer.innerHTML =
    (onX ? `<span class="ed-guide ed-guide--v" style="left:${centreX}mm"></span>` : "") +
    (onY ? `<span class="ed-guide ed-guide--h" style="top:${centreY}mm"></span>` : "");
}

function hideGuides() {
  el.pages.querySelector(".ed-guides")?.remove();
}

/* --- Uploads -------------------------------------------------------------- */

async function uploadPhoto(file, target) {
  if (file.size > kit.upload.max_bytes) {
    toast(`Images must be under ${Math.round(kit.upload.max_bytes / 1024 / 1024)}MB.`);
    return;
  }
  toast("Uploading your photo…", { sticky: true });
  try {
    // Raw bytes with their own content type: no multipart to parse, and the
    // server sniffs the actual format rather than trusting the header.
    const res = await fetch(`/api/cards/${template.slug}/upload`, {
      method: "POST",
      headers: { "Content-Type": file.type || "application/octet-stream", "X-Filename": file.name },
      body: file,
    });
    const body = await res.json();
    if (!res.ok) { toast(body.message || "That photo could not be used."); return; }

    state.uploads.set(body.upload.token, body.upload);
    target.set({
      kind: "photo", upload: body.upload.token, scale: 1, offset_x: 0, offset_y: 0,
    });
    toast(body.upload.low_resolution ? "Added — but it may look soft in print." : "Photo added.");
  } catch {
    toast("That upload did not go through. Try again.");
  }
}

/* --- Preview -------------------------------------------------------------- */

/**
 * What the server thinks still needs attention, shown at the moment the
 * customer approves the card.
 *
 * Not blocking: an empty box or a heading near the trim may be exactly what
 * someone intended, and refusing to let them order over it would be wrong.
 * But they should not find out from the printed card.
 */
function warningList() {
  const items = state.warnings || [];
  if (!items.length) return [];

  const box = document.createElement("div");
  box.className = "ed-preview-warnings";
  const h = document.createElement("p");
  h.className = "ed-preview-warnings__head";
  h.textContent = items.length === 1
    ? "One thing worth a look:"
    : `${items.length} things worth a look:`;
  const list = document.createElement("ul");

  for (const w of items) {
    const li = document.createElement("li");
    const page = template.pages.find((pg) => pg.slug === w.page);
    li.textContent = page ? `${page.label}: ${w.message}` : w.message;
    // Clicking a warning takes you to the thing it is about, which is the
    // difference between a useful warning and a nag.
    if (w.element || w.zone) {
      const jump = document.createElement("button");
      jump.type = "button";
      jump.className = "btn-text";
      jump.textContent = "Show me";
      jump.addEventListener("click", () => {
        closeModal();
        if (w.page) state.page = w.page;
        state.tool = null;
        state.sel = w.element ? { kind: "el", id: w.element } : { kind: "zone", id: w.zone };
        render();
      });
      li.append(" ", jump);
    }
    list.append(li);
  }
  box.append(h, list);
  return [box];
}

async function openPreview() {
  el.modal.hidden = false;
  el.modalTitle.textContent = "Preview";
  el.modalBody.replaceChildren(spinner("Rendering your card…"));
  el.modalFoot.replaceChildren();

  // Flush pending edits so the preview is of what is actually stored.
  clearTimeout(saveTimer);
  await saveNow();

  try {
    const res = await fetch(`/api/cards/${template.slug}/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ doc: state.doc }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      el.modalBody.replaceChildren(message(body.message || "The preview could not be made."));
      return;
    }
    const blob = await res.blob();
    const img = document.createElement("img");
    img.className = "ed-preview-img";
    img.alt = "Every page of your card as it will print";
    img.src = URL.createObjectURL(blob);
    img.addEventListener("load", () => URL.revokeObjectURL(img.src), { once: true });

    const note = document.createElement("p");
    note.className = "ed-preview-note";
    note.textContent =
      "This is rendered the same way the printed card is, so what you see here is what prints.";

    el.modalBody.replaceChildren(img, note, ...warningList());
    el.modalFoot.replaceChildren(...previewActions());
  } catch {
    el.modalBody.replaceChildren(message("Could not reach the server to build a preview."));
  }
}

function previewActions() {
  const form = document.createElement("form");
  form.method = "post";
  form.action = "/cart/add";
  form.className = "ed-buy";

  const hidden = (name, value) => {
    const i = document.createElement("input");
    i.type = "hidden"; i.name = name; i.value = value;
    form.append(i);
  };
  hidden("product", productSlug);
  hidden("design", boot.design.token);
  hidden("qty", "1");
  hidden("next", `/cards/${template.slug}/design`);

  const sizes = document.createElement("div");
  sizes.className = "ed-sizes";
  for (const v of boot.variants) {
    const l = document.createElement("label");
    l.className = "variant";
    const r = document.createElement("input");
    r.type = "radio"; r.name = "variant"; r.value = v.slug;
    r.checked = v.slug === state.size;
    r.addEventListener("change", () => { state.size = v.slug; });
    const label = document.createElement("span");
    label.className = "variant__label";
    label.textContent = v.label;
    const price = document.createElement("span");
    price.className = "variant__price";
    price.textContent = v.price;
    l.append(r, label, price);
    sizes.append(l);
  }

  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "btn btn--block";
  submit.textContent = "Add to cart";

  const back = document.createElement("button");
  back.type = "button";
  back.className = "btn-text ed-keep-editing";
  back.textContent = "Keep editing";
  back.addEventListener("click", closeModal);

  form.append(sizes, submit);
  return [form, back];
}

function spinner(label) {
  const p = document.createElement("p");
  p.className = "ed-spinner";
  p.textContent = label;
  return p;
}

function message(text) {
  const p = document.createElement("p");
  p.className = "ed-warn";
  p.textContent = text;
  return p;
}

function closeModal() {
  el.modal.hidden = true;
  el.modalBody.replaceChildren();
}

/* --- Toast ---------------------------------------------------------------- */

let toastTimer = null;

function toast(text, { sticky = false } = {}) {
  el.toast.textContent = text;
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  if (!sticky) toastTimer = setTimeout(() => { el.toast.hidden = true; }, 3200);
}

/* --- Events --------------------------------------------------------------- */

el.pages.addEventListener("click", (e) => {
  const z = e.target.closest("[data-zone]");
  if (!z) return;
  state.tool = null;
  state.sel = { kind: "zone", id: Number(z.dataset.zone) };
  render();
  el.panelBody.querySelector("textarea, select, input, button")?.focus();
});

/**
 * Everything that starts a gesture on the page.
 *
 * A handle begins a resize or a turn; the body of an element begins a move and
 * also selects it. Clicking the bare page clears the selection, which is how
 * anyone expects to deselect.
 */
el.pages.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 && e.pointerType === "mouse") return;

  const handle = e.target.closest("[data-handle]");
  if (handle) { beginDrag(e, handle.dataset.handle, handle.dataset.el); return; }

  const element = e.target.closest("[data-el]");
  if (element) {
    const id = element.dataset.el;
    const already = state.sel && state.sel.kind === "el" && state.sel.id === id;
    if (!already) {
      state.tool = null;
      state.sel = { kind: "el", id };
      const { element: picked } = elementFor(id);
      state.pen = Boolean(picked && picked.kind === "draw");
      render();
    }
    // In pen mode a press on the selected drawing draws rather than drags.
    if (already && state.pen) {
      const { element: cur } = elementFor(id);
      if (cur && cur.kind === "draw") { beginPen(e, id); return; }
    }
    beginDrag(e, "move", id);
    return;
  }

  // The bare page: deselect. A zone's own click handler runs separately and
  // stops this from firing for it.
  if (e.target.closest(".ed-zone")) return;
  if (state.sel || state.tool) {
    state.sel = null;
    state.tool = null;
    render();
  }
});

window.addEventListener("pointermove", (e) => { movePen(e); moveDrag(e); });
window.addEventListener("pointerup", () => { endPen(); endDrag(); });
window.addEventListener("pointercancel", () => { endPen(); endDrag(); });

el.film.addEventListener("click", (e) => {
  const b = e.target.closest("[data-page-btn]");
  if (!b) return;
  state.page = b.dataset.pageBtn;
  state.sel = null;
  render();
});

document.querySelector(".ed-rail").addEventListener("click", (e) => {
  const b = e.target.closest("[data-tool]");
  if (!b) return;
  const kind = b.dataset.tool;

  if (PANEL_TOOLS.includes(kind)) {
    state.tool = state.tool === kind ? null : kind;
    state.sel = null;
    if (kind === "group" && state.tool === "group") refreshGroup();
    if (kind === "video" && state.tool === "video") pollVideo();
    render();
    el.panelBody.querySelector("button:not([disabled])")?.focus();
    return;
  }
  state.tool = null;

  // The rail *adds*. A template's own slots are the dashed placeholders on the
  // page and are filled by clicking them — which is how both references work,
  // and it keeps one clear rule: things on the page are slots, the rail makes
  // new pieces.
  const id = addElement(kind);
  if (!id) return;
  el.panelBody.querySelector("textarea, select, input, button")?.focus();
});

document.addEventListener("click", (e) => {
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (!act) return;
  if (act === "undo") undo();
  if (act === "redo") redo();
  if (act === "preview") openPreview();
  if (act === "close-panel") { state.sel = null; state.tool = null; render(); }
  if (act === "close-modal") closeModal();
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!el.modal.hidden) { closeModal(); return; }
    if (state.sel || state.tool) {
      state.sel = null; state.tool = null; render();
    }
    return;
  }
  const mod = e.ctrlKey || e.metaKey;
  const editing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);

  // Element keys, only when a free element is selected and the caret is not in
  // a field — otherwise Delete would remove the box someone is typing into.
  if (!mod && !editing && state.sel && state.sel.kind === "el") {
    const step = e.shiftKey ? 5 : 1;
    const nudge = { ArrowLeft: [-step, 0], ArrowRight: [step, 0],
                    ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (nudge) {
      e.preventDefault();
      const { element } = elementFor(state.sel.id);
      if (element) {
        setElement(state.sel.id, {
          x_mm: round3(clampX(element.x_mm + nudge[0], element.w_mm)),
          y_mm: round3(clampY(element.y_mm + nudge[1], element.h_mm)),
        });
      }
      return;
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      removeElement(state.sel.id);
      return;
    }
  }

  if (!mod) return;
  const key = e.key.toLowerCase();
  if (key === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
  else if ((key === "z" && e.shiftKey) || key === "y") { e.preventDefault(); redo(); }
  else if (key === "s") { e.preventDefault(); clearTimeout(saveTimer); saveNow(); }
  else if (key === "d" && state.sel && state.sel.kind === "el") {
    e.preventDefault();
    duplicateElement(state.sel.id);
  }
});

window.addEventListener("resize", fitStage);

/* --- Boot ----------------------------------------------------------------- */

render();
updateHistoryButtons();
setSavedState("saved");

// Exported for the module's own consumers and for driving it from a test
// harness: re-importing this module returns the same instance, so these are
// the live objects rather than a copy.
export {
  state, template, layoutOn, zonesOn, setLayout, saveNow, migrateItems,
  addElement, setElement, removeElement, duplicateElement, layerElement,
  elementsOn, elementFor, setPaper, clampX, clampY,
};
