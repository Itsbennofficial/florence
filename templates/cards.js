"use strict";

const { html, raw, toString, jsonScript } = require("../server/render");
const { format } = require("../server/money");
const { pageHead, breadcrumbs } = require("./shop");
const { icons, image } = require("./components");
const { field } = require("./checkout");
const { config } = require("../server/config");

/* --- Card index ----------------------------------------------------------- */

/**
 * A card is chosen before it is designed, so each tile previews the layout
 * rather than a photograph: the customer is picking a shape to fill in.
 */
/**
 * One card tile. The picture is the card itself, rendered through the same
 * renderer the print file uses (tools/render_card_thumbs.js), so the tile
 * cannot drift from what the customer gets. Before that render exists the
 * tile falls back to a drawn preview, which is what the shop shipped with.
 *
 * Price is deliberately not the headline. Designing costs nothing; the number
 * is what it costs to have it printed and posted, and it says so.
 */
function cardTile(t, currency) {
  return html`<li>
    <a class="card-tile" href="/products/${t.product_slug}">
      <span class="card-tile__paper"
            style="${raw(`aspect-ratio:${t.width_mm} / ${t.height_mm}`)}">
        ${t.srcset && t.slug !== "blank-canvas"
          ? image({ srcset: t.srcset, alt: t.alt || t.title,
                    sizes: "(min-width: 60rem) 22vw, (min-width: 34rem) 45vw, 90vw" })
          : html`<span class="card-tile__drawn" aria-hidden="true">
              <span class="card-tile__occasion">${t.occasion}</span>
              <span class="card-tile__title">${t.title}</span>
              <span class="card-tile__rule"></span>
              <span class="card-tile__hint">${t.photo_zones
                ? `${t.photo_zones} photo ${t.photo_zones === 1 ? "spot" : "spots"}`
                : "Text and stickers"}</span>
            </span>`}
      </span>
      <span class="card-tile__meta">
        <span class="card-tile__name">${t.title}</span>
        <span class="card-tile__price">
          <span class="card-tile__free">Free to design</span>
          ${t.from_minor !== null
            ? html` &middot; printed from ${format(printFrom(t), currency)}`
            : ""}
        </span>
      </span>
    </a>
  </li>`;
}

/**
 * "Printed from" is the cheapest *printed* size, not the cheapest variant.
 * The eCard is the cheapest variant and it is not printed, so leading with it
 * under "printed from" would be wrong on its face.
 */
function printFrom(t) {
  return t.print_from_minor !== undefined && t.print_from_minor !== null
    ? t.print_from_minor
    : t.from_minor;
}

/** A row of tiles under a category heading, with a link to the full list. */
function categoryRail({ category, templates, currency, showAll = true }) {
  if (!templates.length) return "";
  return html`
  <section class="card-rail" data-reveal>
    <div class="card-rail__head">
      <h2 class="card-rail__title">
        <a href="/cards/${category.slug}">${category.title}</a>
      </h2>
      ${category.blurb ? html`<p class="card-rail__blurb">${category.blurb}</p>` : ""}
      ${showAll && category.count > templates.length
        ? html`<a class="btn-text card-rail__all" href="/cards/${category.slug}">
            All ${category.count}</a>`
        : ""}
    </div>
    <ul class="card-grid card-grid--rail">
      ${templates.map((t) => cardTile(t, currency))}
    </ul>
  </section>`;
}

function blankPitch(blank, currency) {
  if (!blank) return "";
  return html`<div class="wrap">
    <a class="blank-pitch" href="/products/${blank.product_slug}" data-reveal>
      <span class="blank-pitch__art" aria-hidden="true"
            style="${raw(`aspect-ratio:${blank.width_mm} / ${blank.height_mm}`)}">
        <span class="blank-pitch__box blank-pitch__box--a"></span>
        <span class="blank-pitch__box blank-pitch__box--b"></span>
        <span class="blank-pitch__box blank-pitch__box--c"></span>
      </span>
      <span class="blank-pitch__body">
        <span class="blank-pitch__kicker">Design it yourself &middot; free</span>
        <span class="blank-pitch__title">START FROM A BLANK CARD</span>
        <span class="blank-pitch__text">
          An empty card and a set of tools. Drop in words, your own photos
          and stickers, drag them where you want them, turn them, layer
          them, and pick the paper. Designing costs nothing — you pay only
          if you want it printed and posted.
        </span>
        <span class="blank-pitch__cta">Start designing</span>
      </span>
    </a>
  </div>`;
}

/**
 * The cards hub. A row per occasion, Moonpig-style, rather than one flat grid:
 * with fifty designs a flat grid is a wall, and nobody shopping for a sympathy
 * card wants to scroll past the balloons to reach it.
 */
function cardsIndex({ templates, currency, categories, byCategory }) {
  const blank = templates.find((t) => t.slug === "blank-canvas") || null;

  const featured = (categories.trait || []).filter((c) =>
    ["most-popular", "new-designs"].includes(c.slug) && byCategory[c.slug]?.length);
  const occasions = (categories.occasion || []).filter((c) => byCategory[c.slug]?.length);

  return html`
  <section class="section section--tight">
    ${pageHead({
      title: "PERSONALISED CARDS",
      subtitle: "Free to design, every one of them. Pick a card, make it yours, and see exactly how it prints — you pay only if you want it printed and posted.",
      trail: [{ label: "Home", href: "/" }, { label: "Cards" }],
    })}

    <div class="wrap">
      <nav class="card-cats" aria-label="Card occasions">
        ${occasions.map((c) => html`<a href="/cards/${c.slug}">${c.title}</a>`)}
        ${(categories.trait || []).filter((c) => c.count && !["most-popular", "new-designs"].includes(c.slug))
          .map((c) => html`<a class="card-cats__trait" href="/cards/${c.slug}">${c.title}</a>`)}
      </nav>
    </div>

    ${blankPitch(blank, currency)}

    <div class="wrap">
      ${featured.map((c) => categoryRail({
        category: c, templates: (byCategory[c.slug] || []).slice(0, 8), currency,
      }))}
      ${occasions.map((c) => categoryRail({
        category: c, templates: (byCategory[c.slug] || []).slice(0, 4), currency,
      }))}
    </div>
  </section>

  <section class="section section--tight section--alt">
    <div class="wrap richtext" data-reveal>
      <h2>HOW IT WORKS</h2>
      <ol class="steps">
        <li><span class="steps__n">1</span><span>Pick a card. Designing it is free.</span></li>
        <li><span class="steps__n">2</span><span>Write your message, add photos and stickers.</span></li>
        <li><span class="steps__n">3</span><span>Preview exactly how it prints. Pay only if you want it printed and posted.</span></li>
      </ol>
    </div>
  </section>`;
}

/** One category's full list. */
function cardCategoryPage({ category, templates, currency, categories }) {
  const siblings = (categories[category.kind] || []).filter((c) => c.count);
  return html`
  <section class="section section--tight">
    ${pageHead({
      title: category.title.toUpperCase(),
      subtitle: category.blurb || "Free to design. Pay only if you want it printed and posted.",
      trail: [{ label: "Home", href: "/" }, { label: "Cards", href: "/cards" },
              { label: category.title }],
    })}
    <div class="wrap">
      <nav class="card-cats" aria-label="Other ${category.kind}s">
        ${siblings.map((c) => html`<a href="/cards/${c.slug}"
          ${c.slug === category.slug ? raw('aria-current="page"') : ""}>${c.title}</a>`)}
      </nav>
      ${templates.length
        ? html`<ul class="card-grid" data-reveal>
            ${templates.map((t) => cardTile(t, currency))}
          </ul>`
        : html`<p class="acct__empty">Nothing here yet. <a class="btn-text" href="/cards">See every card</a>.</p>`}
    </div>
  </section>`;
}

/**
 * The public signing page for a group card. Whoever holds the link sees the
 * card's front, adds a name and a message, and sees who else has signed —
 * names only; the messages stay a surprise for the person it's for.
 */
function signPage({ shared, image: img, names, max, nameMax, messageMax, error, values, done }) {
  const closed = !shared.signing_open || shared.status !== "draft";
  const full = names.length >= max;
  return html`
  <section class="section">
    <div class="wrap sign">
      <div class="sign__card" aria-hidden="true">
        ${img
          ? html`<span class="card-tile__paper sign__paper">
              ${image({ srcset: img.srcset, alt: "", sizes: "(min-width: 48rem) 22rem, 60vw" })}
            </span>`
          : ""}
      </div>
      <div class="sign__body">
        <p class="label">Group card</p>
        <h1 class="sign__title">SIGN THE CARD</h1>
        <p class="sign__lead">
          Someone is putting together <strong>${shared.template_title}</strong> and wants
          your name in it. Write a few words below — that's all it takes. Your message
          is printed inside the card.
        </p>

        ${done
          ? html`<div class="notice sign__done">
              <strong>Thanks, ${done.name}.</strong> You're in the card.
              ${names.length > 1
                ? html` Signed so far: ${names.join(", ")}.`
                : ""}
            </div>`
          : closed
            ? html`<div class="notice">Signing on this card has closed.
                ${names.length ? html` ${names.length} people signed it.` : ""}</div>`
            : full
              ? html`<div class="notice">This card is full — ${max} people have signed it.</div>`
              : html`<form class="sign__form" method="post" action="/cards/sign/${shared.share_token}">
                  ${error && error.field !== "name" && error.field !== "message"
                    ? html`<div class="notice notice--bad">${error.message}</div>` : ""}
                  ${field({
                    id: "sign-name", name: "name", label: "Your name", value: values.name || "",
                    required: true, autocomplete: "name",
                    error: error && error.field === "name" ? error.message : null,
                  })}
                  ${field({
                    id: "sign-message", name: "message", label: "Your message", rows: 4,
                    value: values.message || "",
                    hint: `Up to ${messageMax} characters. Handwritten style, printed inside.`,
                    error: error && error.field === "message" ? error.message : null,
                  })}
                  <button class="btn" type="submit">Add my message</button>
                </form>`}

        ${!done && names.length
          ? html`<p class="sign__names">Already signed: ${names.join(", ")}.</p>`
          : ""}

        <p class="sign__foot">
          Want one of your own? <a class="btn-text" href="/cards">Every card is free to design</a>.
        </p>
      </div>
    </div>
  </section>`;
}

/** The page a printed QR opens: the video, and nothing in the way of it. */
function videoPage({ video }) {
  const ready = video && video.status === "ready";
  return html`
  <section class="section">
    <div class="wrap vmsg">
      <p class="label">A video message</p>
      <h1 class="vmsg__title">${ready ? "PRESS PLAY" : "ALMOST READY"}</h1>
      ${ready
        ? html`<div class="vmsg__player">
            <video controls playsinline preload="metadata" poster="${video.poster}">
              <source src="${video.src}" type="video/mp4">
              Your browser can't play this video. <a href="${video.src}">Download it instead</a>.
            </video>
          </div>
          <p class="vmsg__lead">Someone sent you a card with this inside it. Turn the sound up.</p>`
        : video && video.status === "failed"
          ? html`<p class="vmsg__lead">This video couldn't be prepared. The sender has been told.</p>`
          : html`<p class="vmsg__lead">The video is still being prepared. Try again in a minute.</p>`}
      <p class="vmsg__foot">
        Sent with a card from <a href="/">${config.brand.name}</a>.
        <a class="btn-text" href="/cards">Make one of your own — free to design</a>.
      </p>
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
function editor({ template, design, kit, variants, currency, productSlug, groupable = false,
                  video = null, videoLimits = null, ideas = null }) {
  const videoable = template.pages.some((p) => p.slug === "back");
  return toString(html`<!doctype html>
<html lang="en" class="editor-html">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Design your ${template.title} card | Florence</title>
<meta name="robots" content="noindex">
<link rel="preload" href="/fonts/caveat-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/fonts/fonts.css?v=${config.assetVersion}">
<link rel="stylesheet" href="/fonts/fonts-cards.css?v=${config.assetVersion}">
<link rel="stylesheet" href="/styles/tokens.css?v=${config.assetVersion}">
<link rel="stylesheet" href="/styles/base.css?v=${config.assetVersion}">
<link rel="stylesheet" href="/styles/card.css?v=${config.assetVersion}">
<link rel="stylesheet" href="/styles/editor.css?v=${config.assetVersion}">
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
    <button class="ed-tool" type="button" data-tool="shape" aria-pressed="false">
      <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="9" height="9" rx="1"/><circle cx="16.5" cy="16.5" r="4.5"/><path d="m8 14-4 7h8z"/></svg>
      <span>Shapes</span>
    </button>
    <button class="ed-tool" type="button" data-tool="draw" aria-pressed="false">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20c3-1 4-3 6-6l8-8 2 2-8 8c-3 2-5 3-8 4z"/><path d="m14 8 2 2"/></svg>
      <span>Draw</span>
    </button>
    <button class="ed-tool" type="button" data-tool="background" aria-pressed="false">
      <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8" cy="8" r="1.2"/><circle cx="14" cy="10" r="1.2"/><circle cx="9" cy="15" r="1.2"/><circle cx="16" cy="16" r="1.2"/></svg>
      <span>Backdrop</span>
    </button>
    <button class="ed-tool" type="button" data-tool="ideas" aria-pressed="false">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5c.7.6 1 1.4 1 2.5h6c0-1.1.3-1.9 1-2.5A6 6 0 0 0 12 3z"/></svg>
      <span>Ideas</span>
    </button>
    <button class="ed-tool" type="button" data-tool="qr" aria-pressed="false">
      <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM19 14h2v2h-2zM14 19h2v2h-2zM18 18h3v3h-3z"/></svg>
      <span>QR link</span>
    </button>
    ${groupable ? html`<button class="ed-tool" type="button" data-tool="group" aria-pressed="false">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.2"/><circle cx="17" cy="9.5" r="2.4"/><path d="M3 19c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5M15 18.5c0-2.3 1.7-4 4-4 1 0 1.9.3 2 .5"/></svg>
      <span>Group</span>
    </button>` : ""}
    ${videoable ? html`<button class="ed-tool" type="button" data-tool="video" aria-pressed="false">
      <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="13" height="12" rx="1.5"/><path d="m16 10 5-3v10l-5-3z"/></svg>
      <span>Video</span>
    </button>` : ""}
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
  template, design, kit, variants, currency, productSlug, video, videoLimits, ideas,
})}</script>
<script type="module" src="/js/editor/editor.js?v=${config.assetVersion}"></script>
</body>
</html>`);
}

module.exports = { cardsIndex, cardCategoryPage, cardTile, signPage, videoPage, editor };
