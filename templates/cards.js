"use strict";

const { html, raw, toString, jsonScript } = require("../server/render");
const { format } = require("../server/money");
const { pageHead, breadcrumbs } = require("./shop");
const { icons } = require("./components");

/* --- Card index ----------------------------------------------------------- */

/**
 * A card is chosen before it is designed, so each tile previews the layout
 * rather than a photograph: the customer is picking a shape to fill in.
 */
function cardsIndex({ templates, currency }) {
  // The blank canvas is a different offer from the templates — start with
  // nothing rather than fill something in — so it leads the page in its own
  // right instead of sitting in the grid looking like a card with no artwork.
  const blank = templates.find((t) => t.slug === "blank-canvas") || null;
  const laidOut = templates.filter((t) => t !== blank);

  return html`
  <section class="section section--tight">
    ${pageHead({
      title: "PERSONALISED CARDS",
      subtitle: "Start from nothing, or from a layout. Either way you see exactly how it prints before you send it.",
      trail: [{ label: "Home", href: "/" }, { label: "Cards" }],
    })}
    ${blank
      ? html`<div class="wrap">
          <a class="blank-pitch" href="/products/${blank.product_slug}" data-reveal>
            <span class="blank-pitch__art" aria-hidden="true"
                  style="${raw(`aspect-ratio:${blank.width_mm} / ${blank.height_mm}`)}">
              <span class="blank-pitch__box blank-pitch__box--a"></span>
              <span class="blank-pitch__box blank-pitch__box--b"></span>
              <span class="blank-pitch__box blank-pitch__box--c"></span>
            </span>
            <span class="blank-pitch__body">
              <span class="blank-pitch__kicker">Design it yourself</span>
              <span class="blank-pitch__title">START FROM A BLANK CARD</span>
              <span class="blank-pitch__text">
                An empty card and a set of tools. Drop in words, your own photos
                and stickers, drag them where you want them, turn them, layer
                them, and pick the paper. Nothing is fixed in place.
              </span>
              <span class="blank-pitch__cta">
                ${blank.from_minor !== null
                  ? `Start designing — from ${format(blank.from_minor, currency)}`
                  : "Start designing"}
              </span>
            </span>
          </a>
        </div>`
      : ""}
    <div class="wrap">
      ${laidOut.length
        ? html`<h2 class="cards-index__heading">Or start from a layout</h2>`
        : ""}
      <ul class="card-grid" data-reveal>
        ${laidOut.map((t) => html`<li>
          <a class="card-tile" href="/products/${t.product_slug}">
            <span class="card-tile__paper" aria-hidden="true"
                  style="${raw(`aspect-ratio:${t.width_mm} / ${t.height_mm}`)}">
              <span class="card-tile__occasion">${t.occasion}</span>
              <span class="card-tile__title">${t.title}</span>
              <span class="card-tile__rule"></span>
              <span class="card-tile__hint">
                ${t.photo_zones
                  ? `${t.photo_zones} photo ${t.photo_zones === 1 ? "spot" : "spots"}`
                  : "Text and stickers"}
              </span>
            </span>
            <span class="card-tile__meta">
              <span class="card-tile__name">${t.title}</span>
              <span class="card-tile__price">
                ${t.from_minor !== null ? `From ${format(t.from_minor, currency)}` : ""}
              </span>
            </span>
          </a>
        </li>`)}
      </ul>
    </div>
  </section>

  <section class="section section--tight section--alt">
    <div class="wrap richtext" data-reveal>
      <h2>HOW IT WORKS</h2>
      <ol class="steps">
        <li><span class="steps__n">1</span><span>Pick a card and a size.</span></li>
        <li><span class="steps__n">2</span><span>Write your message, add photos and stickers.</span></li>
        <li><span class="steps__n">3</span><span>Preview exactly how it prints, then add it to your order.</span></li>
      </ol>
    </div>
  </section>`;
}

/* --- Editor shell --------------------------------------------------------- */

/**
 * The editor is a full-screen takeover with its own chrome — no site header or
 * footer — because designing is a task, not a page to browse. The layout the
 * client asked for: Exit / Undo / Redo / Preview across the top, a tool rail
 * down the left, and the card's pages as a filmstrip along the bottom.
 *
 * Everything below is a shell. The zones, their contents and every control are
 * built by /js/editor/editor.js from the template and document handed over in
 * the boot payload.
 */
function editor({ template, design, kit, variants, currency, productSlug }) {
  return toString(html`<!doctype html>
<html lang="en" class="editor-html">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Design your ${template.title} card | Florence</title>
<meta name="robots" content="noindex">
<link rel="preload" href="/fonts/caveat-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/fonts/fonts.css">
<link rel="stylesheet" href="/styles/tokens.css">
<link rel="stylesheet" href="/styles/base.css">
<link rel="stylesheet" href="/styles/card.css">
<link rel="stylesheet" href="/styles/editor.css">
</head>
<body class="editor-body">

<header class="ed-bar">
  <a class="ed-exit" href="/products/${productSlug}">
    <span aria-hidden="true">&larr;</span> Exit
  </a>

  <div class="ed-history">
    <button class="ed-icon" type="button" data-act="undo" disabled aria-label="Undo">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5 4 10l5 5"/><path d="M4 10h9a6 6 0 0 1 0 12h-3"/></svg>
    </button>
    <button class="ed-icon" type="button" data-act="redo" disabled aria-label="Redo">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5 5 5-5 5"/><path d="M20 10h-9a6 6 0 0 0 0 12h3"/></svg>
    </button>
    <span class="ed-saved" data-saved-state role="status">Saved</span>
  </div>

  <button class="btn ed-preview" type="button" data-act="preview">Preview</button>
</header>

<div class="ed-main">
  <nav class="ed-rail" aria-label="Tools">
    <button class="ed-tool" type="button" data-tool="layouts" aria-pressed="false">
      <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16"/><path d="M3 13h18M13 13v7"/></svg>
      <span>Layouts</span>
    </button>
    <button class="ed-tool" type="button" data-tool="text" aria-pressed="false">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 6h14M12 6v13"/></svg>
      <span>Text</span>
    </button>
    <button class="ed-tool" type="button" data-tool="photo" aria-pressed="false">
      <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14"/><path d="m6 16 4-5 3 3 2-2 3 4"/><circle cx="9" cy="9.5" r="1.4"/></svg>
      <span>Photos</span>
    </button>
    <button class="ed-tool" type="button" data-tool="sticker" aria-pressed="false">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9 10h.01M15 10h.01M8.5 14.5a4.5 4.5 0 0 0 7 0"/></svg>
      <span>Stickers</span>
    </button>
  </nav>

  <div class="ed-stage" data-stage>
    <div class="ed-pages" data-pages></div>
  </div>

  <aside class="ed-panel" data-panel hidden aria-live="polite">
    <div class="ed-panel__head">
      <h2 class="ed-panel__title" data-panel-title>Edit</h2>
      <button class="ed-icon" type="button" data-act="close-panel" aria-label="Close">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5 5 19"/></svg>
      </button>
    </div>
    <div class="ed-panel__body" data-panel-body></div>
  </aside>
</div>

<footer class="ed-film">
  <div class="ed-film__strip" data-film></div>
</footer>

<div class="ed-modal" data-modal hidden>
  <div class="ed-modal__scrim" data-act="close-modal"></div>
  <div class="ed-modal__panel" role="dialog" aria-modal="true" aria-labelledby="ed-modal-title">
    <div class="ed-modal__head">
      <h2 id="ed-modal-title" data-modal-title>Preview</h2>
      <button class="ed-icon" type="button" data-act="close-modal" aria-label="Close preview">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5 5 19"/></svg>
      </button>
    </div>
    <div class="ed-modal__body" data-modal-body></div>
    <div class="ed-modal__foot" data-modal-foot></div>
  </div>
</div>

<p class="ed-toast" data-toast hidden role="status"></p>

<script id="ed-boot" type="application/json">${jsonScript({
  template, design, kit, variants, currency, productSlug,
})}</script>
<script type="module" src="/js/editor/editor.js"></script>
</body>
</html>`);
}

module.exports = { cardsIndex, editor };
