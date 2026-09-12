"use strict";

const { html, raw, cx } = require("../server/render");
const { format } = require("../server/money");

/* --- Media --------------------------------------------------------------- */

/**
 * Responsive <img>. `srcset` is the stored [{w, src}] list; `sizes` tells the
 * browser how wide the image renders so it can pick sensibly.
 */
function image({ srcset, alt = "", sizes = "100vw", width, height, loading = "lazy", fetchpriority }) {
  const list = typeof srcset === "string" ? JSON.parse(srcset) : srcset;
  if (!list || !list.length) return html``;
  const largest = list[list.length - 1];
  return html`<img
    src="${largest.src}"
    srcset="${list.map((s) => `${s.src} ${s.w}w`).join(", ")}"
    sizes="${sizes}"
    alt="${alt}"
    ${width ? raw(`width="${width}"`) : ""}
    ${height ? raw(`height="${height}"`) : ""}
    loading="${loading}"
    decoding="async"
    ${fetchpriority ? raw(`fetchpriority="${fetchpriority}"`) : ""}
  >`;
}

/**
 * Art-directed <picture>. `sources` is [{media, srcset}] tried in order, with
 * `fallback` as the <img>. Use where a single crop cannot serve both a wide
 * viewport and a phone.
 */
function picture({ sources, fallback, alt = "", sizes = "100vw", loading = "lazy", fetchpriority }) {
  return html`<picture>
    ${sources.map((s) => html`<source media="${s.media}" sizes="${sizes}"
        srcset="${s.srcset.map((x) => `${x.src} ${x.w}w`).join(", ")}">`)}
    ${image({ srcset: fallback, alt, sizes, loading, fetchpriority })}
  </picture>`;
}

/* --- Icons ---------------------------------------------------------------- */

const icons = {
  search: raw(`<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`),
  account: raw(`<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5"/></svg>`),
  bag: raw(`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14l1 14H4L5 7Z"/><path d="M9 7V5a3 3 0 0 1 6 0v2"/></svg>`),
  burger: raw(`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M3 12h18M3 18h18"/></svg>`),
  caret: raw(`<svg class="caret" viewBox="0 0 10 6" aria-hidden="true" focusable="false"><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`),
  arrowLeft: raw(`<svg viewBox="0 0 32 16" aria-hidden="true"><path d="M31 8H1m0 0 7-7M1 8l7 7"/></svg>`),
  arrowRight: raw(`<svg viewBox="0 0 32 16" aria-hidden="true"><path d="M1 8h30m0 0-7-7m7 7-7 7"/></svg>`),
  instagram: raw(`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.2c3.2 0 3.6 0 4.9.07 1.2.05 1.8.25 2.2.42.6.22 1 .48 1.4.9.4.4.7.8.9 1.4.2.4.4 1 .4 2.2.1 1.3.1 1.7.1 4.9s0 3.6-.1 4.9c0 1.2-.2 1.8-.4 2.2-.2.6-.5 1-.9 1.4-.4.4-.8.7-1.4.9-.4.2-1 .4-2.2.4-1.3.1-1.7.1-4.9.1s-3.6 0-4.9-.1c-1.2 0-1.8-.2-2.2-.4-.6-.2-1-.5-1.4-.9-.4-.4-.7-.8-.9-1.4-.2-.4-.4-1-.4-2.2C2.2 15.6 2.2 15.2 2.2 12s0-3.6.1-4.9c0-1.2.2-1.8.4-2.2.2-.6.5-1 .9-1.4.4-.4.8-.7 1.4-.9.4-.2 1-.4 2.2-.4C8.4 2.2 8.8 2.2 12 2.2Zm0 3.4a6.4 6.4 0 1 0 0 12.8 6.4 6.4 0 0 0 0-12.8Zm0 10.5a4.1 4.1 0 1 1 0-8.2 4.1 4.1 0 0 1 0 8.2Zm6.6-10.8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Z"/></svg>`),
  tiktok: raw(`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16.6 5.8a4.8 4.8 0 0 1-1-2.8h-3v12.2a2.6 2.6 0 1 1-1.9-2.5V9.6a5.7 5.7 0 1 0 4.9 5.6V9.4a7.8 7.8 0 0 0 4.4 1.4V7.8a4.8 4.8 0 0 1-3.4-2Z"/></svg>`),
  x: raw(`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17.7 3h3.3l-7.2 8.2L22 21h-6.6l-5.2-6.7L4.3 21H1l7.7-8.8L1.3 3H8l4.7 6.2L17.7 3Zm-1.2 16h1.8L7.6 4.9H5.6L16.5 19Z"/></svg>`),
  whatsapp: raw(`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15l-1.3 4.7 4.8-1.3A10 10 0 1 0 12 2Zm0 1.8a8.2 8.2 0 1 1-4.3 15.2l-.3-.2-2.8.8.8-2.8-.2-.3A8.2 8.2 0 0 1 12 3.8Zm-3 4c-.2 0-.5.1-.7.4-.3.3-.9.9-.9 2.1s.9 2.4 1 2.6c.1.2 1.8 2.8 4.4 3.8 2.2.9 2.6.7 3.1.7.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.3-.2-.5-.3l-1.8-.9c-.3-.1-.5-.1-.6.1l-.7.9c-.1.2-.3.2-.5.1-.2-.1-1-.4-2-1.2-.7-.6-1.2-1.4-1.4-1.7-.1-.2 0-.4.1-.5l.4-.5.3-.5c.1-.2 0-.4 0-.5l-.8-1.9c-.2-.5-.4-.4-.6-.4h-.5Z"/></svg>`),
};

/* --- Currency switcher ---------------------------------------------------
   A <details> holding one submit button per currency. No JS required: each
   button posts its own value, and the server redirects back to `next`.
   ------------------------------------------------------------------------- */

function currencySwitcher({ current, available, next, id = "currency-menu" }) {
  const { CURRENCIES } = require("../server/money");
  const cur = CURRENCIES[current];
  return html`<form class="currency" method="post" action="/currency">
    <input type="hidden" name="next" value="${next}">
    <details class="currency__details" id="${id}">
      <summary class="currency__summary" title="Change currency">
        <span aria-hidden="true">${cur.symbol}</span>
        <span>${current}</span>
        ${icons.caret}
        <span class="visually-hidden">Change currency, currently ${current}</span>
      </summary>
      <ul class="currency__list">
        ${available.map((code) => html`<li>
          <button class="currency__option" type="submit" name="to" value="${code}"
                  ${code === current ? raw('aria-current="true"') : ""}>
            <span class="currency__code">${code}</span>
            <span class="currency__symbol">${CURRENCIES[code].symbol}</span>
          </button>
        </li>`)}
      </ul>
    </details>
  </form>`;
}

/* --- Section pieces ------------------------------------------------------- */

function sectionHead({ label, href, controlsId }) {
  return html`<div class="carousel__head">
    ${href
      ? html`<a class="label carousel__label" href="${href}">${label}</a>`
      : html`<span class="label carousel__label">${label}</span>`}
    <div class="carousel__controls">
      <button class="carousel__btn" type="button" data-carousel-prev="${controlsId}"
              aria-controls="${controlsId}" aria-label="Previous">${icons.arrowLeft}</button>
      <button class="carousel__btn" type="button" data-carousel-next="${controlsId}"
              aria-controls="${controlsId}" aria-label="Next">${icons.arrowRight}</button>
    </div>
  </div>`;
}

/**
 * Stand-in for a product with no photograph yet. Shows the product's own name
 * rather than an empty grey box, so the grid still reads as a considered page.
 */
function mediaPlaceholder(label) {
  return html`<div class="media-placeholder"><span>${label}</span></div>`;
}

function productCard(p, currency) {
  const price = p.from_minor === p.to_minor
    ? format(p.from_minor, currency)
    : `From ${format(p.from_minor, currency)}`;
  // A card product's image is the card itself, rendered at its true aspect,
  // so it is shown whole on its own paper rather than cropped to the photo
  // tile's 3:4 — a postcard is landscape and would lose half of itself.
  const isCard = p.kind === "card";
  return html`<a class="${cx("card", isCard && "card--paper")}" href="/products/${p.slug}">
    <div class="card__media">
      ${p.srcset
        ? image({ srcset: p.srcset, alt: p.alt, sizes: "(max-width: 48rem) 72vw, 21rem" })
        : mediaPlaceholder(p.title)}
      ${p.badge ? html`<span class="card__badge">${p.badge}</span>` : ""}
    </div>
    <div>
      <h3 class="card__title">${p.title}</h3>
      <p class="card__price">${isCard
        ? html`<span class="card__free">Free to design</span> &middot; printed from
               ${format(p.print_from_minor ?? p.from_minor, currency)}`
        : price}</p>
    </div>
  </a>`;
}

function carousel({ id, label, href, items, bleed = false, cardWidth }) {
  return html`<div class="${cx("carousel", bleed && "carousel--bleed")}" data-reveal>
    ${sectionHead({ label, href, controlsId: id })}
    <div class="carousel__rail" id="${id}" data-carousel
         ${cardWidth ? raw(`style="--card-w:${cardWidth}"`) : ""}>
      ${items}
    </div>
  </div>`;
}

function faq({ title, items }) {
  return html`<div class="faq" data-reveal>
    <h2 class="faq__title heading-2">${title}</h2>
    ${items.map((item, i) => html`<div class="faq__item">
      <h3>
        <button class="faq__q" type="button" aria-expanded="false" aria-controls="faq-a-${i}"
                data-faq-toggle>
          <span>${item.q}</span>
          <span class="faq__sign" aria-hidden="true"></span>
        </button>
      </h3>
      <div class="faq__a" id="faq-a-${i}" data-open="false" role="region">
        <div><p>${item.a}</p></div>
      </div>
    </div>`)}
  </div>`;
}

module.exports = {
  image, picture, icons, sectionHead, productCard, carousel, faq, currencySwitcher,
  mediaPlaceholder,
};
