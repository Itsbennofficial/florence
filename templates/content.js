"use strict";

const { html, raw } = require("../server/render");
const { pageHead } = require("./shop");
const { format } = require("../server/money");
const { field } = require("./checkout");
const { image, productCard } = require("./components");

/**
 * Content pages.
 *
 * Deliberately small: a heading, a lede and a column of blocks. Two of those
 * blocks are tables built from the live database rather than typed into the
 * JSON, because a published delivery price that disagrees with the one charged
 * at checkout is worse than no published price at all.
 */

function block(b, { zones, bands, currency }) {
  if (b.h2) return html`<h2>${b.h2}</h2>`;
  if (b.p) return html`<p>${b.p}</p>`;
  if (b.ul) return html`<ul class="prose__list">${b.ul.map((i) => html`<li>${i}</li>`)}</ul>`;
  if (b.dl) {
    return html`<dl class="prose__dl">
      ${b.dl.map(([term, def]) => html`<dt>${term}</dt><dd>${def}</dd>`)}
    </dl>`;
  }
  if (b.table === "zones") return zoneTable(zones, currency);
  if (b.table === "bands") return bandTable(bands, currency);
  return "";
}

function zoneTable(zones, currency) {
  return html`<div class="prose__table-wrap">
    <table class="prose__table">
      <thead><tr><th>Area</th><th>Covers</th><th class="num">Fee</th></tr></thead>
      <tbody>
        ${zones.map((z) => html`<tr>
          <td>${z.label}</td>
          <td class="prose__table-note">${z.description}</td>
          <td class="num">${z.fee === null ? "—" : format(z.fee, currency)}</td>
        </tr>`)}
      </tbody>
    </table>
  </div>`;
}

function bandTable(bands, currency) {
  return html`<div class="prose__table-wrap">
    <table class="prose__table">
      <thead><tr><th>Destination</th><th>Typical time</th><th class="num">Postage</th></tr></thead>
      <tbody>
        ${bands.map((b) => html`<tr>
          <td>${b.label}</td>
          <td class="prose__table-note">${b.days_label}</td>
          <td class="num">${b.fee === null ? "—" : format(b.fee, currency)}</td>
        </tr>`)}
      </tbody>
    </table>
  </div>`;
}

function page({ page: p, slug, zones, bands, currency }) {
  return html`
  <section class="section section--tight">
    ${pageHead({ title: p.title, subtitle: p.subtitle,
                 trail: [{ label: "Home", href: "/" }, { label: p.title }] })}
    <div class="wrap">
      <article class="prose">
        ${p.blocks.map((b) => block(b, { zones, bands, currency }))}
      </article>
    </div>
  </section>`;
}

/* --- Contact -------------------------------------------------------------- */

function contact({ values, errors, sent, brand }) {
  if (sent) {
    return html`
    <section class="section section--tight">
      ${pageHead({ title: "THANK YOU",
                   trail: [{ label: "Home", href: "/" }, { label: "Contact" }] })}
      <div class="wrap column">
        <p class="notice" role="status">
          Your message is on its way. We answer within one working day —
          usually a good deal sooner.
        </p>
        <div class="btn-row"><a class="btn" href="/collections">Back to the shop</a></div>
      </div>
    </section>`;
  }

  return html`
  <section class="section section--tight">
    ${pageHead({ title: "CONTACT", subtitle: "A real person reads these.",
                 trail: [{ label: "Home", href: "/" }, { label: "Contact" }] })}
    <div class="wrap">
      <div class="contact">
        <form class="contact__form" method="post" action="/contact" novalidate>
          ${Object.keys(errors).length
            ? html`<p class="notice notice--bad" role="alert">
                Some details need another look. They're marked below.
              </p>`
            : ""}

          ${field({ name: "name", label: "Your name", value: values.name,
                    error: errors.name, required: true, autocomplete: "name" })}
          ${field({ name: "email", label: "Your email", value: values.email,
                    error: errors.email, required: true, type: "email",
                    autocomplete: "email" })}
          ${field({ name: "order", label: "Order number", value: values.order,
                    error: errors.order, hint: "If it's about an order — like FLR-ABC123." })}
          ${field({ name: "message", label: "Message", value: values.message,
                    error: errors.message, required: true, rows: 6 })}

          <!-- A field no person sees and every naive bot fills in. Anything
               that arrives with it filled is dropped without comment. -->
          <div class="visually-hidden" aria-hidden="true">
            <label for="f-company">Company</label>
            <input id="f-company" name="company" type="text" tabindex="-1" autocomplete="off">
          </div>

          <button class="btn" type="submit">Send</button>
        </form>

        <aside class="contact__aside">
          <h2>Other ways</h2>
          <dl class="prose__dl">
            ${brand.whatsapp ? html`<dt>WhatsApp</dt>
            <dd><a href="${brand.whatsapp}" target="_blank" rel="noopener">${brand.whatsappNumber || "Message us"}</a>
              — the quickest way to reach us.</dd>` : ""}
            <dt>Email</dt>
            <dd><a href="mailto:${brand.email}">${brand.email}</a></dd>
            <dt>Where we are</dt>
            <dd>Nairobi, Kenya</dd>
            <dt>Deliveries</dt>
            <dd>Seven days a week, including public holidays.</dd>
          </dl>
          <p class="prose__note">
            Chasing an order? Quote the order number and we can look it up
            straight away.
          </p>
        </aside>
      </div>
    </div>
  </section>`;
}

/* --- Reviews -------------------------------------------------------------- */

function stars(n) {
  return html`<span class="stars" aria-label="${n} out of 5 stars">${
    [1, 2, 3, 4, 5].map((i) => html`<span class="${i <= n ? "star is-on" : "star"}" aria-hidden="true">★</span>`)
  }</span>`;
}

/** A grid of approved reviews. Renders nothing when there are none. */
function reviewList(reviews) {
  if (!reviews.length) return "";
  return html`<ul class="review-list">
    ${reviews.map((r) => html`<li class="review" data-reveal>
      ${stars(r.rating)}
      <blockquote class="review__body">${r.body}</blockquote>
      <p class="review__who">
        <strong>${r.name}</strong>${r.location ? html`, ${r.location}` : ""}
        ${r.verified ? html`<span class="review__verified">Verified purchase</span>` : ""}
        ${r.ordered ? html`<span class="review__ordered">${r.ordered}</span>` : ""}
      </p>
    </li>`)}
  </ul>`;
}

/**
 * The review form. `back` names where to land afterwards: the home page's
 * reviews section or the reviews page itself.
 */
function reviewForm({ values, errors, back = "", signedIn = false }) {
  return html`<form class="review-form" method="post" action="/reviews#review-form" id="review-form" novalidate>
    ${Object.keys(errors).length
      ? html`<p class="notice notice--bad" role="alert">Some details need another look. They're marked below.</p>`
      : ""}
    <fieldset class="rating ${errors.rating ? "formfield--bad" : ""}">
      <legend>Your rating<span aria-hidden="true"> *</span></legend>
      <div class="rating__stars">
        ${[5, 4, 3, 2, 1].map((n) => html`<input type="radio" name="rating" id="rate-${n}" value="${n}"
              ${Number(values.rating) === n ? raw("checked") : ""}><label for="rate-${n}" title="${n} star${n === 1 ? "" : "s"}">★</label>`)}
      </div>
      ${errors.rating ? html`<p class="formfield__error">${errors.rating}</p>` : ""}
    </fieldset>
    <div class="ck-grid">
      ${field({ name: "name", label: "Your name", value: values.name, error: errors.name,
                required: true, autocomplete: "given-name", hint: "First name is fine." })}
      ${field({ name: "location", label: "Where you are", value: values.location,
                error: errors.location, hint: "Kilimani, Karen, London..." })}
    </div>
    ${field({ name: "ordered", label: "What you ordered", value: values.ordered,
              error: errors.ordered, hint: "A bouquet, a cake, a wedding, flower crowns..." })}
    ${field({ name: "body", label: "Your review", value: values.body, error: errors.body,
              required: true, rows: 4 })}
    ${signedIn
      ? html`<p class="formfield__hint">You're signed in with a paid order, so no order number is needed. Quote one below only if you want to review a particular order.</p>
        ${field({ name: "order", label: "Order number", value: values.order, error: errors.order,
                  hint: "Optional. Like FLR-ABC123." })}`
      : html`<div class="ck-grid">
          ${field({ name: "email", label: "Email you ordered with", value: values.email, error: errors.email,
                    required: true, type: "email", autocomplete: "email", hint: "Never shown." })}
          ${field({ name: "order", label: "Order number", value: values.order, error: errors.order,
                    required: true, hint: "Like FLR-ABC123, from your confirmation email." })}
        </div>`}
    <div class="visually-hidden" aria-hidden="true">
      <label for="f-company">Company</label>
      <input id="f-company" name="company" type="text" tabindex="-1" autocomplete="off">
    </div>
    ${back ? html`<input type="hidden" name="back" value="${back}">` : ""}
    <button class="btn" type="submit">Post the review</button>
    <p class="formfield__hint">Only customers with a paid order can review. Reviews are read by a person before they appear.</p>
  </form>`;
}

function reviewsPage({ reviews, summary, values, errors, sent, signedIn = false }) {
  const trail = [{ label: "Home", href: "/" }, { label: "Reviews" }];
  return html`
  <section class="section section--tight">
    ${pageHead({
      title: "REVIEWS",
      subtitle: summary.n
        ? `${summary.avg} out of 5 from ${summary.n} ${summary.n === 1 ? "review" : "reviews"}.`
        : "Ordered from Florence? You would be the first to say so here.",
      trail,
    })}
    <div class="wrap">
      ${reviewList(reviews)}
    </div>
  </section>
  <section class="section section--tight section--alt" id="review-form">
    <div class="wrap review-form-wrap">
      <div>
        <h2>Leave a review</h2>
        <p class="measure">
          Tell people what you ordered and how it went. Good or bad, we read
          every one and we would rather hear it than not. You'll need the
          order number from your confirmation email.
        </p>
      </div>
      ${sent
        ? html`<p class="notice" role="status">
            Thank you. Your review is with us and will appear once someone has read it.
          </p>`
        : reviewForm({ values, errors, signedIn })}
    </div>
  </section>`;
}

/* --- Catalogue ------------------------------------------------------------ */

/**
 * The catalogue: every design on Florence's price list, with its price.
 *
 * Built from data/catalogue.json (tools/import_catalogue.py): the client's
 * WhatsApp batches of 7 Dec 2026 and the tiles of her "Product Price List"
 * PDF. Each design has a short number (W040, P0417) that the customer quotes
 * when ordering; the tile links to the custom-flowers form with that number,
 * its photograph and its price already filled in.
 *
 * Sections, top to bottom: fixed prices in bands, arrangement fees (cash,
 * snack and baby bouquets, where the contents are extra), then the designs
 * with no price on the list. The filter is plain links to those sections;
 * main.js turns them into an in-place filter.
 */
function catalogueTile(item, priceOf, i) {
  const price = item.price_kind === "fixed" ? priceOf(item.price)
    : item.price_kind === "from" ? `Fee from ${priceOf(item.price)}`
    : "Ask for a price";
  return html`<li class="cat-item">
    <a class="cat-item__link" href="/flowers/custom?design=${item.ref}#enquire">
      <span class="cat-item__media">
        ${image({ srcset: item.widths, alt: item.note || `Florence design ${item.ref}`,
                  sizes: "(min-width: 72rem) 16rem, (min-width: 40rem) 30vw, 46vw",
                  width: item.natural.w, height: item.natural.h,
                  loading: i < 8 ? "eager" : "lazy" })}
        <span class="cat-item__order" aria-hidden="true">Order this</span>
      </span>
      <span class="cat-item__meta">
        <span class="cat-item__price">${price}</span>
        <span class="cat-item__ref">No. ${item.ref}</span>
      </span>
      ${item.note ? html`<span class="cat-item__note">${item.note}</span>` : ""}
      <span class="visually-hidden">Order design ${item.ref}</span>
    </a>
  </li>`;
}

function catalogue({ catalogue: cat, products, currency, priceOf }) {
  const fixed = cat.items.filter((i) => i.price_kind === "fixed");
  const sections = cat.bands.map((b) => {
    const items = fixed.filter((i) => i.band === b.slug);
    if (!items.length) return null;
    // Word the band from the prices actually in it, so it never promises a
    // KSh 1,600 bouquet that turns out to be KSh 1,550.
    const lo = Math.min(...items.map((i) => i.price));
    const hi = Math.max(...items.map((i) => i.price));
    const label = lo === hi ? priceOf(lo) : b.max === null ? `${priceOf(lo)} and up` : `${priceOf(lo)} to ${priceOf(hi)}`;
    return { slug: b.slug, label, items };
  }).filter(Boolean);
  const fees = cat.items.filter((i) => i.price_kind === "from");
  const quotes = cat.items.filter((i) => i.price_kind === "quote");
  if (fees.length) sections.push({ slug: "arrangement-fees", label: "Cash, snack and baby bouquets", items: fees,
    lede: "The price is our arrangement fee. The cash, snacks or baby things inside are on top, and you choose them." });
  if (quotes.length) sections.push({ slug: "on-request", label: "Priced to your brief", items: quotes,
    lede: "Designs we've made that aren't on the price list. Pick one and we'll price it for your date, size and colours." });
  let n = 0;

  return html`
  <section class="section section--tight">
    ${pageHead({
      title: "CATALOGUE & PRICES",
      subtitle: `${cat.items.length} designs we've made, with their prices. Pick one, quote its number and we'll make it for you.`,
      trail: [{ label: "Home", href: "/" }, { label: "Flowers", href: "/collections" }, { label: "Catalogue & prices" }],
    })}
    <div class="wrap">
      <nav class="cat-filter" aria-label="Filter by price" data-cat-filter>
        <a class="cat-filter__chip" href="#catalogue" data-filter="all" aria-current="true">All <span>${cat.items.length}</span></a>
        ${sections.map((s) => html`<a class="cat-filter__chip" href="#${s.slug}" data-filter="${s.slug}">${s.label} <span>${s.items.length}</span></a>`)}
      </nav>
      <p class="cat-addons">
        <strong>Add a ribbon to any bouquet:</strong>
        ${cat.addons.map((a, i) => html`${i ? " or " : ""}${a.label.toLowerCase()} ${priceOf(a.kes)}`)}.
        Prices are for the bouquet as photographed; delivery is extra.
      </p>
    </div>
  </section>

  <div id="catalogue" class="cat-sections">
    ${sections.map((s) => html`<section class="section section--tight cat-band" id="${s.slug}" data-cat-band="${s.slug}">
      <div class="wrap">
        <div class="cat-band__head">
          <h2 class="heading-2">${s.label}</h2>
          <span class="cat-band__count">${s.items.length} ${s.items.length === 1 ? "design" : "designs"}</span>
        </div>
        ${s.lede ? html`<p class="lede column">${s.lede}</p>` : ""}
        <ul class="cat-grid">
          ${s.items.map((item) => catalogueTile(item, priceOf, n++))}
        </ul>
      </div>
    </section>`)}
  </div>

  <section class="section section--tight section--invert on-invert">
    <div class="wrap text-center">
      <h2 class="heading-2">Don't see it?</h2>
      <p class="lede measure">Send us a photograph, a colour or a budget and we'll build something around it.</p>
      <div class="btn-row btn-row--center">
        <a class="btn btn--outline" href="/flowers/custom">Ask for a custom order</a>
      </div>
    </div>
  </section>
  ${products.length
    ? html`<section class="section section--tight section--alt">
        <div class="wrap">
          <h2 class="work-section-head">Ready to order today</h2>
          <div class="product-grid" data-reveal>
            ${products.map((p) => productCard(p, currency))}
          </div>
        </div>
      </section>`
    : ""}`;
}

/* --- Newsletter ----------------------------------------------------------- */

const NEWSLETTER_STATES = {
  thanks: ["YOU'RE ON THE LIST",
    "Thank you. A welcome email is on its way. If it isn't in your inbox in a few minutes, check the spam folder."],
  already: ["YOU'RE ALREADY ON THE LIST",
    "That address is already signed up, so there's nothing more to do."],
  invalid: ["CHECK YOUR EMAIL",
    "That doesn't look like a working email address. Please check it and try again."],
  limited: ["PLEASE TRY LATER",
    "We've had a lot of sign-ups from your network in the last hour. Please try again a little later."],
  unsubscribed: ["YOU'RE UNSUBSCRIBED",
    "You won't get any more emails from the Florence list. Changed your mind? Sign up again any time."],
  unknown: ["LINK NOT RECOGNISED",
    "That unsubscribe link doesn't match anyone on our list. It may already have been used."],
};

function newsletterForm({ email = "" } = {}) {
  return html`
  <form class="newsletter__form" method="post" action="/api/newsletter">
    <label class="visually-hidden" for="nlp-email">Email address</label>
    <input class="field" id="nlp-email" name="email" type="email" required
           placeholder="Your email" value="${email}">
    <input type="hidden" name="source" value="page">
    <div class="visually-hidden" aria-hidden="true">
      <label for="nlp-company">Company</label>
      <input id="nlp-company" name="company" type="text" tabindex="-1" autocomplete="off">
    </div>
    <button class="btn" type="submit">Sign up</button>
  </form>`;
}

function newsletterResult({ state, email = "", token = "" }) {
  if (state === "confirm") {
    // A link in an email is opened by scanners as well as people, so the link
    // only shows this button. Nothing changes until it is pressed.
    return html`
    <section class="section section--tight">
      ${pageHead({ title: "UNSUBSCRIBE",
                   trail: [{ label: "Home", href: "/" }, { label: "Unsubscribe" }] })}
      <div class="wrap column">
        <p>Stop receiving emails from the Florence list at <strong>${email}</strong>?</p>
        <form method="post" action="/newsletter/unsubscribe/${token}">
          <button class="btn" type="submit">Unsubscribe</button>
        </form>
      </div>
    </section>`;
  }

  const [title, text] = NEWSLETTER_STATES[state] || NEWSLETTER_STATES.invalid;
  const bad = state === "invalid" || state === "limited" || state === "unknown";
  return html`
  <section class="section section--tight">
    ${pageHead({ title, trail: [{ label: "Home", href: "/" }, { label: "Florence list" }] })}
    <div class="wrap column">
      <p class="notice${bad ? " notice--bad" : ""}" role="${bad ? "alert" : "status"}">${text}</p>
      ${state === "invalid" || state === "unsubscribed" ? newsletterForm({ email }) : ""}
      <div class="btn-row"><a class="btn" href="/collections">Back to the shop</a></div>
    </div>
  </section>`;
}

module.exports = { page, contact, reviewsPage, reviewList, reviewForm, stars, catalogue,
                   newsletterResult, NEWSLETTER_STATES };
