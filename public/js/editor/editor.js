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

const boot = JSON.parse(document.getElementById("ed-boot").textContent);
const { template, kit, productSlug } = boot;

const PX_PER_MM = 96 / 25.4;

const state = {
  doc: boot.design.doc,
  uploads: new Map(boot.design.uploads.map((u) => [u.token, u])),
  page: template.pages.find((p) => p.editable)?.slug || template.pages[0].slug,
  // Which panel is open: null for a selected zone's fields, "layouts" for the
  // layout chooser. Selecting a zone clears it, and vice versa — the panel
  // only ever shows one thing.
  tool: null,
  selected: null,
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
 */
function commit(mutate, { rerender = true } = {}) {
  state.history.push(clone(state.doc));
  if (state.history.length > 60) state.history.shift();
  state.future.length = 0;
  mutate(state.doc);
  state.dirty = true;
  if (rerender) render();
  updateHistoryButtons();
  scheduleSave();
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
  state.selected = null;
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

function setItem(zoneId, patch) {
  commit((doc) => {
    const { page } = zoneOf(zoneId);
    const items = doc.pages[page.slug] || (doc.pages[page.slug] = []);
    const i = items.findIndex((x) => x.zone === zoneId);
    if (i === -1) items.push({ zone: zoneId, ...patch });
    else items[i] = { ...items[i], ...patch };
  });
}

function clearItem(zoneId) {
  commit((doc) => {
    const { page } = zoneOf(zoneId);
    const items = doc.pages[page.slug] || [];
    const i = items.findIndex((x) => x.zone === zoneId);
    if (i !== -1) items.splice(i, 1);
  });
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
  node.style.background = page.background_color;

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
    z.classList.toggle("is-selected", state.selected === zone.id);
    z.style.left = mm(zone.x_mm);
    z.style.top = mm(zone.y_mm);
    z.style.width = mm(zone.w_mm);
    z.style.height = mm(zone.h_mm);
    if (zone.rotation) z.style.transform = `rotate(${zone.rotation}deg)`;

    if (item) z.append(buildItem(item, zone));
    else if (page.editable) z.append(buildPlaceholder(zone));

    node.append(z);
  }
  return node;
}

function buildItem(item, zone) {
  if (item.kind === "text") {
    const d = document.createElement("div");
    d.className = "cz-item--text";
    const font = kit.fonts.find((f) => f.id === item.font) || kit.fonts[0];
    const color = kit.colors.find((c) => c.id === item.color) || kit.colors[0];
    d.style.fontFamily = font.stack;
    // pt -> mm, so the on-screen size is the printed size.
    d.style.fontSize = mm(((item.size_pt / 72) * 25.4).toFixed(3));
    d.style.lineHeight = "1.25";
    d.style.color = color.hex;
    d.style.textAlign = item.align;
    d.textContent = item.text;
    return d;
  }
  if (item.kind === "photo") {
    const img = document.createElement("img");
    img.className = "cz-item--photo";
    img.alt = "";
    img.src = `/cards/upload/${item.upload}`;
    img.style.transform =
      `translate(${item.offset_x * 50}%, ${item.offset_y * 50}%) scale(${item.scale})`;
    return img;
  }
  const img = document.createElement("img");
  img.className = "cz-item--sticker";
  img.alt = "";
  img.src = `/img/stickers/${item.sticker}.svg`;
  img.style.transform = `rotate(${item.rotation}deg) scale(${item.scale})`;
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
  // Fit last: on a narrow screen an open panel is a bottom sheet that takes
  // space away from the stage, so the available area is only known once the
  // panel's own state is settled.
  document.body.classList.toggle("has-sheet", state.selected !== null || Boolean(state.tool));
  fitStage();
}

/**
 * The rail's own state. Layouts is a toggle, so it has to show whether it is
 * on; the other tools jump to a zone and are momentary, so they never are.
 */
function renderRail() {
  for (const button of document.querySelectorAll(".ed-rail [data-tool]")) {
    const on = button.dataset.tool === "layouts" && state.tool === "layouts";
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

    const filled = (state.doc.pages[page.slug] || []).length;
    const total = zonesOn(page.slug).length;
    const dot = document.createElement("span");
    dot.className = "ed-thumb__count";
    dot.textContent = total ? `${filled}/${total}` : "—";

    paper.append(dot);
    const label = document.createElement("span");
    label.className = "ed-thumb__label";
    label.textContent = page.label;
    b.append(paper, label);
    strip.append(b);
  }
  el.film.replaceChildren(strip);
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

  el.panelBody.replaceChildren(body);
}

function renderPanel() {
  if (state.tool === "layouts") { renderLayoutPanel(); return; }
  if (state.selected === null) {
    el.panel.hidden = true;
    el.panelBody.replaceChildren();
    return;
  }
  const { zone } = zoneOf(state.selected);
  if (!zone) { el.panel.hidden = true; return; }

  el.panel.hidden = false;
  const titles = { text: "Text", photo: "Photo", sticker: "Sticker" };
  el.panelTitle.textContent = titles[zone.kind];

  const body = document.createElement("div");
  body.className = "ed-fields";
  if (zone.kind === "text") body.append(...textFields(zone));
  if (zone.kind === "photo") body.append(...photoFields(zone));
  if (zone.kind === "sticker") body.append(...stickerFields(zone));

  const item = itemFor(zone.id);
  if (item) {
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn-text ed-remove";
    remove.textContent = "Remove";
    remove.addEventListener("click", () => { clearItem(zone.id); });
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

function textFields(zone) {
  const item = itemFor(zone.id) || {};
  const max = Math.min(zone.constraints.max_chars || kit.limits.max_text_chars,
                       kit.limits.max_text_chars);
  // Order matters and must match the server: model.js filters the zone's own
  // font list, so its first entry is the template author's intended default.
  // Filtering the kit instead would silently prefer whichever font happens to
  // come first in the kit, and the editor would default differently from the
  // stored design.
  const allowedFonts = (zone.constraints.fonts && zone.constraints.fonts.length)
    ? zone.constraints.fonts.map((id) => kit.fonts.find((f) => f.id === id)).filter(Boolean)
    : kit.fonts;

  const ta = document.createElement("textarea");
  ta.className = "field ed-textarea";
  ta.rows = 4;
  ta.maxLength = max;
  ta.value = item.text || "";
  ta.placeholder = zone.placeholder || "Your words";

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
      setItem(zone.id, {
        kind: "text",
        text: ta.value,
        font: item.font || allowedFonts[0].id,
        size_pt: item.size_pt || zone.constraints.size_pt || allowedFonts[0].default_pt,
        color: item.color || "ink",
        align: item.align || zone.constraints.align || "center",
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
  fontSel.addEventListener("change", () => setItem(zone.id, { kind: "text", text: ta.value, font: fontSel.value }));

  const sizeSel = document.createElement("select");
  sizeSel.className = "field";
  for (const pt of kit.sizes_pt) {
    const o = document.createElement("option");
    o.value = String(pt);
    o.textContent = `${pt} pt`;
    o.selected = Number(item.size_pt || zone.constraints.size_pt) === pt;
    sizeSel.append(o);
  }
  sizeSel.addEventListener("change", () =>
    setItem(zone.id, { kind: "text", text: ta.value, size_pt: Number(sizeSel.value) }));

  const swatches = document.createElement("div");
  swatches.className = "ed-swatches";
  for (const c of kit.colors) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ed-swatch";
    b.style.background = c.hex;
    b.title = c.label;
    b.setAttribute("aria-label", c.label);
    b.setAttribute("aria-pressed", String((item.color || "ink") === c.id));
    b.addEventListener("click", () => setItem(zone.id, { kind: "text", text: ta.value, color: c.id }));
    swatches.append(b);
  }

  const aligns = document.createElement("div");
  aligns.className = "ed-segment";
  for (const a of kit.aligns) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ed-seg";
    b.textContent = a[0].toUpperCase() + a.slice(1);
    b.setAttribute("aria-pressed",
      String((item.align || zone.constraints.align || "center") === a));
    b.addEventListener("click", () => setItem(zone.id, { kind: "text", text: ta.value, align: a }));
    aligns.append(b);
  }

  const taWrap = field("Your words", ta);
  taWrap.append(count);
  return [taWrap, field("Font", fontSel), field("Size", sizeSel),
          field("Colour", swatches), field("Align", aligns)];
}

function photoFields(zone) {
  const item = itemFor(zone.id) || {};
  const out = [];

  const file = document.createElement("input");
  file.type = "file";
  file.className = "field";
  file.accept = kit.upload.accept.join(",");
  file.addEventListener("change", async () => {
    const f = file.files && file.files[0];
    if (f) await uploadPhoto(f, zone.id);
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
      setItem(zone.id, { kind: "photo", upload: item.upload, scale: Number(zoom.value) }));
    out.push(field("Zoom", zoom));

    for (const [axis, label] of [["offset_x", "Move across"], ["offset_y", "Move up and down"]]) {
      const r = document.createElement("input");
      r.type = "range";
      r.className = "ed-range";
      r.min = "-1"; r.max = "1"; r.step = "0.05";
      r.value = String(item[axis] ?? 0);
      r.addEventListener("input", () =>
        setItem(zone.id, { kind: "photo", upload: item.upload, [axis]: Number(r.value) }));
      out.push(field(label, r));
    }
  }
  return out;
}

function stickerFields(zone) {
  const item = itemFor(zone.id) || {};
  const grid = document.createElement("div");
  grid.className = "ed-stickers";
  for (const s of kit.stickers) {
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
    b.addEventListener("click", () => setItem(zone.id, {
      kind: "sticker", sticker: s.id,
      rotation: item.rotation ?? zone.rotation ?? 0, scale: item.scale ?? 1,
    }));
    grid.append(b);
  }
  const out = [field("Pick a sticker", grid)];

  if (item.sticker) {
    const rot = document.createElement("input");
    rot.type = "range";
    rot.className = "ed-range";
    rot.min = String(kit.limits.rotation_range[0]);
    rot.max = String(kit.limits.rotation_range[1]);
    rot.step = "1";
    rot.value = String(item.rotation ?? 0);
    rot.addEventListener("input", () =>
      setItem(zone.id, { kind: "sticker", sticker: item.sticker, rotation: Number(rot.value) }));
    out.push(field("Tilt", rot));

    const sc = document.createElement("input");
    sc.type = "range";
    sc.className = "ed-range";
    sc.min = String(kit.limits.scale_range[0]);
    sc.max = String(kit.limits.scale_range[1]);
    sc.step = "0.05";
    sc.value = String(item.scale ?? 1);
    sc.addEventListener("input", () =>
      setItem(zone.id, { kind: "sticker", sticker: item.sticker, scale: Number(sc.value) }));
    out.push(field("Size", sc));
  }
  return out;
}

/* --- Uploads -------------------------------------------------------------- */

async function uploadPhoto(file, zoneId) {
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
    setItem(zoneId, {
      kind: "photo", upload: body.upload.token, scale: 1, offset_x: 0, offset_y: 0,
    });
    toast(body.upload.low_resolution ? "Added — but it may look soft in print." : "Photo added.");
  } catch {
    toast("That upload did not go through. Try again.");
  }
}

/* --- Preview -------------------------------------------------------------- */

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

    el.modalBody.replaceChildren(img, note);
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
  state.selected = Number(z.dataset.zone);
  render();
  el.panelBody.querySelector("textarea, select, input, button")?.focus();
});

el.film.addEventListener("click", (e) => {
  const b = e.target.closest("[data-page-btn]");
  if (!b) return;
  state.page = b.dataset.pageBtn;
  state.selected = null;
  render();
});

document.querySelector(".ed-rail").addEventListener("click", (e) => {
  const b = e.target.closest("[data-tool]");
  if (!b) return;
  const kind = b.dataset.tool;

  if (kind === "layouts") {
    state.tool = state.tool === "layouts" ? null : "layouts";
    state.selected = null;
    render();
    el.panelBody.querySelector("button:not([disabled])")?.focus();
    return;
  }
  state.tool = null;

  // Jump to the first zone of that kind that still needs filling; if they are
  // all filled, go to the first one so the tool always does something.
  const pages = [pageOf(state.page), ...template.pages.filter((p) => p.slug !== state.page)];
  for (const page of pages) {
    if (!page.editable) continue;
    const zones = zonesOn(page.slug).filter((z) => z.kind === kind);
    const target = zones.find((z) => !itemFor(z.id)) || zones[0];
    if (target) {
      state.page = page.slug;
      state.selected = target.id;
      render();
      el.panelBody.querySelector("textarea, select, input, button")?.focus();
      return;
    }
  }
  toast(`This card has no ${kind} spots.`);
});

document.addEventListener("click", (e) => {
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (!act) return;
  if (act === "undo") undo();
  if (act === "redo") redo();
  if (act === "preview") openPreview();
  if (act === "close-panel") { state.selected = null; state.tool = null; render(); }
  if (act === "close-modal") closeModal();
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!el.modal.hidden) { closeModal(); return; }
    if (state.selected !== null || state.tool) {
      state.selected = null; state.tool = null; render();
    }
    return;
  }
  const mod = e.ctrlKey || e.metaKey;
  if (!mod) return;
  const key = e.key.toLowerCase();
  if (key === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
  else if ((key === "z" && e.shiftKey) || key === "y") { e.preventDefault(); redo(); }
  else if (key === "s") { e.preventDefault(); clearTimeout(saveTimer); saveNow(); }
});

window.addEventListener("resize", fitStage);

/* --- Boot ----------------------------------------------------------------- */

render();
updateHistoryButtons();
setSavedState("saved");

// Exported for the module's own consumers and for driving it from a test
// harness: re-importing this module returns the same instance, so these are
// the live objects rather than a copy.
export { state, template, layoutOn, zonesOn, setLayout, saveNow, migrateItems };
