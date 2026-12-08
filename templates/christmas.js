"use strict";

const { html } = require("../server/render");
const { CURRENCIES } = require("../server/money");
const { image, picture, productCard } = require("./components");

/*
 * The Christmas Edit (/christmas).
 *
 * Everything on this page is the client's own: the photographs are from the
 * EUVA Beauty installation, the prices are from her list of 7 Dec 2026. The
 * page has three jobs, in order: sell the pieces, show that Florence installs
 * them, and turn a rough idea into a quote request with the sums already done.
 *
 * The one place colour enters this otherwise monochrome site is the season's
 * velvet red, and only on this page and its nav item.
 */

/** Whole days until 25 December in Nairobi; null once Christmas has passed. */
function sleepsToChristmas(now = new Date()) {
  const eat = new Date(now.getTime() + 3 * 3600 * 1000);
  const y = eat.getUTCFullYear();
  const today = Date.UTC(y, eat.getUTCMonth(), eat.getUTCDate());
  const xmas = Date.UTC(y, 11, 25);
  const days = Math.round((xmas - today) / 86400000);
  return days >= 0 ? days : null;
}

function sleepsLine(days) {
  if (days === null) return "";
  if (days === 0) return "It's Christmas Day";
  return `${days} ${days === 1 ? "sleep" : "sleeps"} to Christmas`;
}

function christmas({ page, products, currency, priceOf, minorOf }) {
  const days = sleepsToChristmas();
  const cur = CURRENCIES[currency];
  return html`
  <!-- 1. Hero: the bow, a little snow, the count of sleeps. -->
  <section class="hero xmas-hero">
    <div class="hero__media">
      ${picture({
        sources: [{ media: "(min-width: 48rem)", srcset: page.hero.wide }],
        fallback: page.hero.tall,
        alt: page.hero.alt,
        sizes: "100vw",
        loading: "eager",
        fetchpriority: "high",
      })}
    </div>
    <div class="xmas-snow" aria-hidden="true"></div>
    <div class="wrap hero__content">
      ${days !== null
        ? html`<p class="xmas-sleeps" data-xmas-sleeps>${sleepsLine(days)}</p>`
        : ""}
      <h1 class="hero__title">Straight from Santa's workshop</h1>
      <p class="hero__sub">The Christmas Edit: velvet bows, baubles, trees and lights.
        Buy the pieces, or let us dress the whole place.</p>
      <div class="btn-row xmas-hero__ctas">
        <a class="btn" href="#shop">Shop the edit</a>
        <a class="btn-text" href="/christmas/installation">Book an installation</a>
      </div>
    </div>
  </section>

  <!-- 2. The pieces, priced. -->
  <section class="section section--tight" id="shop">
    <div class="wrap">
      <div class="xmas-head" data-reveal>
        <p class="label xmas-kicker">The Christmas Edit</p>
        <h2 class="heading-2">Seven pieces, one very festive front door</h2>
        <p class="lede column">Each one works on its own. Put three or four
          together and your space transforms overnight.</p>
      </div>
      <div class="product-grid" data-reveal>
        ${products.map((p) => productCard(p, currency))}
      </div>
    </div>
  </section>

  <!-- 3. The installation they came from. -->
  <section class="section section--tight section--alt xmas-installed">
    <div class="wrap xmas-installed__grid">
      <figure class="xmas-installed__lead" data-reveal>
        ${image({ srcset: page.installation[0].widths, alt: page.installation[0].alt,
                  sizes: "(min-width: 60rem) 50vw, 100vw",
                  width: page.installation[0].natural.w, height: page.installation[0].natural.h })}
      </figure>
      <div class="xmas-installed__text" data-reveal>
        <p class="label xmas-kicker">Dressed by Florence</p>
        <h2 class="heading-2">From the pavement to the ceiling</h2>
        <p>One salon, dressed for the season: a velvet bow over the door, a bauble
          garland along the window, a tree at the entrance and twenty gift boxes
          floating from the ceiling inside.</p>
        <p>Every piece on this page was part of it. We bring them, put them up
          and make sure the street can see it from the other side of the road.</p>
        <div class="xmas-installed__pair">
          ${page.installation.slice(1).map((img) => html`<figure>
            ${image({ srcset: img.widths, alt: img.alt, sizes: "(min-width: 60rem) 22vw, 50vw",
                      width: img.natural.w, height: img.natural.h })}
          </figure>`)}
        </div>
        <div class="btn-row">
          <a class="btn" href="/christmas/installation">Book an installation</a>
          <a class="btn-text" href="#plan">Plan it first</a>
        </div>
      </div>
    </div>
  </section>

  <!-- 4. The foldable tree, in motion. -->
  <section class="section--invert on-invert xmas-clip">
    <div class="wrap xmas-clip__inner">
      <div class="xmas-clip__video">
        <video src="${page.video.src}" poster="${page.video.poster}" title="${page.video.title}"
               autoplay muted loop playsinline preload="metadata" disablepictureinpicture></video>
      </div>
      <div class="xmas-clip__text" data-reveal>
        <p class="label xmas-kicker">Foldable Christmas Tree</p>
        <h2 class="heading-2">Folds flat in January. Opens in seconds next December.</h2>
        <p class="lede">A full, decorated tree that packs away instead of taking over the store room.</p>
        <p class="xmas-clip__price">${priceOf((products.find((p) => p.slug === "christmas-foldable-tree") || {}).kes)}</p>
        <a class="btn btn--outline" href="/products/christmas-foldable-tree">See the tree</a>
      </div>
    </div>
  </section>

  <!-- 5. The planner: quantities in, a total and a quote request out.
       A plain GET form, so it works with JavaScript off; the script only
       keeps the total up to date as you type. -->
  <section class="section section--tight" id="plan">
    <div class="wrap xmas-plan">
      <div class="xmas-plan__intro" data-reveal>
        <p class="label xmas-kicker">Plan your decor</p>
        <h2 class="heading-2">Build the look, see the total</h2>
        <p>Choose how many of each piece you'd like and send it to us. We'll come
          back with a price for the pieces and for putting them up.</p>
        <p class="xmas-plan__note">Not sure how many you need? Leave the numbers
          at zero, tell us about the space and we'll suggest a mix.</p>
      </div>
      <form class="xmas-plan__form" method="get" action="/christmas/installation" data-xmas-plan
            data-sym="${cur.symbol}" data-dec="${cur.decimals}" data-gap="${cur.space ? " " : ""}">
        <ul class="xmas-plan__list">
          ${products.map((p) => html`<li class="xmas-plan__row">
            <div class="xmas-plan__thumb">
              ${p.srcset ? image({ srcset: p.srcset, alt: "", sizes: "4rem" }) : ""}
            </div>
            <label class="xmas-plan__name" for="q-${p.slug}">
              <span>${p.title}</span>
              <span class="xmas-plan__unit">${priceOf(p.kes)} &middot; ${p.variant}</span>
            </label>
            <div class="xmas-plan__qty">
              <button type="button" class="xmas-plan__step" data-step="-1"
                      aria-label="One fewer ${p.title}" hidden>&minus;</button>
              <input id="q-${p.slug}" name="${p.slug}" type="number" inputmode="numeric"
                     min="0" max="99" step="1" value="0" data-minor="${minorOf(p.kes)}">
              <button type="button" class="xmas-plan__step" data-step="1"
                      aria-label="One more ${p.title}" hidden>+</button>
            </div>
          </li>`)}
        </ul>
        <div class="xmas-plan__total" aria-live="polite">
          <span class="label">Pieces</span>
          <strong data-plan-total>${priceOf(0)}</strong>
        </div>
        <p class="xmas-plan__fine">Prices are for the pieces. Installation is quoted
          with your request.</p>
        <button class="btn btn--block" type="submit">Ask for a quote with these</button>
      </form>
    </div>
  </section>

  <!-- 6. The usual promise, in red for once. -->
  <section class="section--invert on-invert xmas-strip">
    <div class="wrap xmas-strip__inner">
      <p>Same-day delivery across Nairobi on orders before 5pm.</p>
      <a class="btn-text" href="/catalogue">Flowers for the season, with prices</a>
    </div>
  </section>`;
}

/** Turn the planner's query string into the enquiry message. */
function planMessage(searchParams, products, priceOf) {
  const lines = [];
  let total = 0;
  for (const p of products) {
    const n = Math.min(99, Math.max(0, parseInt(searchParams.get(p.slug), 10) || 0));
    if (!n) continue;
    total += n * p.kes;
    const unit = p.variant === "Each" ? "" : ` (${p.variant})`;
    lines.push(`${n} x ${p.title}${unit} at ${priceOf(p.kes)}`);
  }
  if (!lines.length) return "";
  return [
    "I'd like a quote to install these:",
    ...lines.map((l) => `- ${l}`),
    `Pieces total: ${priceOf(total)}`,
    "",
    "The space: ",
  ].join("\n");
}

module.exports = { christmas, planMessage, sleepsToChristmas };
