"use strict";

const { html, raw } = require("../server/render");
const { image, mediaPlaceholder } = require("./components");
const { pageHead } = require("./shop");
const { field } = require("./checkout");

/**
 * Florence's event work: weddings, cakes, birthdays, airport welcomes, and the
 * flowers made for named events.
 *
 * These pages are not the shop. Nothing here has a price or a cart — a wedding
 * is quoted and an activation is scoped — so every page ends in an enquiry
 * rather than a button. The photographs do the selling, which is why the
 * galleries are laid out to let a good picture be big rather than forcing
 * everything into one grid.
 */

/* --- Galleries ------------------------------------------------------------ */

/**
 * A gallery that varies its own rhythm.
 *
 * A uniform grid of 34 phone photographs is a contact sheet, not a portfolio.
 * This gives every fourth picture a double-width cell and lets landscapes take
 * two columns, so the page has some shape to it — and it reads the shape the
 * importer recorded rather than measuring anything at render time.
 */
function gallery(images, { sizes = "(min-width: 60rem) 33vw, 100vw" } = {}) {
  if (!images.length) return "";
  return html`<ul class="work-gallery">
    ${images.map((img, i) => {
      const wide = img.shape === "landscape" || img.shape === "square" || i % 7 === 3;
      return html`<li class="work-gallery__cell ${wide ? "is-wide" : ""}">
        ${image({ srcset: img.srcset, alt: img.alt, sizes,
                  width: img.width, height: img.height })}
        ${img.caption ? html`<span class="work-gallery__caption">${img.caption}</span>` : ""}
      </li>`;
    })}
  </ul>`;
}

/* --- The hub -------------------------------------------------------------- */

function occasions({ services }) {
  return html`
  <section class="section section--tight">
    ${pageHead({
      title: "OCCASIONS",
      subtitle: "The days people plan for, and the ones they don't. Everything here is quoted, not priced — tell us what you're doing and we'll come back with a number.",
      trail: [{ label: "Home", href: "/" }, { label: "Occasions" }],
    })}
    <div class="wrap">
      <ul class="occasion-list">
        ${services.map((s, i) => html`<li class="occasion ${i % 2 ? "occasion--flip" : ""}" data-reveal>
          <a class="occasion__media" href="/occasions/${s.slug}" tabindex="-1" aria-hidden="true">
            ${s.hero
              ? image({ srcset: s.hero.srcset, alt: "", sizes: "(min-width: 60rem) 50vw, 100vw",
                        width: s.hero.width, height: s.hero.height })
              : mediaPlaceholder(s.title)}
          </a>
          <div class="occasion__body">
            <span class="occasion__kicker">${s.kicker}</span>
            <h2 class="occasion__title">
              <a href="/occasions/${s.slug}">${s.title}</a>
            </h2>
            <p class="occasion__lede">${s.lede}</p>
            <span class="occasion__cta">See the work</span>
          </div>
        </li>`)}
      </ul>
    </div>
  </section>`;
}

/* --- A service ------------------------------------------------------------ */

function service({ category: c, brand, values = {}, errors = {}, sent = false }) {
  const hero = c.images.find((i) => i.featured) || c.images[0] || null;
  const rest = c.images.filter((i) => i !== hero);

  return html`
  <article class="work">
    ${hero
      ? html`<section class="work-hero">
          <div class="work-hero__media">
            ${image({ srcset: hero.srcset, alt: hero.alt, sizes: "100vw",
                      width: hero.width, height: hero.height,
                      loading: "eager", fetchpriority: "high" })}
          </div>
          <div class="wrap work-hero__body">
            <span class="work-hero__kicker">${c.kicker}</span>
            <h1 class="work-hero__title">${c.title}</h1>
            <p class="work-hero__lede">${c.lede}</p>
          </div>
        </section>`
      : html`<section class="section section--tight">
          ${pageHead({ title: c.title.toUpperCase(), subtitle: c.lede,
                       trail: [{ label: "Home", href: "/" },
                               { label: "Occasions", href: "/occasions" },
                               { label: c.title }] })}
        </section>`}

    <section class="section section--tight">
      <div class="wrap work-intro">
        <div class="work-intro__text">
          ${String(c.body || "").split("\n\n").map((p) => html`<p>${p}</p>`)}
        </div>
        ${c.made.length
          ? html`<aside class="work-made">
              <h2>What that includes</h2>
              <ul>${c.made.map((m) => html`<li>${m}</li>`)}</ul>
            </aside>`
          : ""}
      </div>
    </section>

    ${c.children.length ? caseStrip(c.children) : ""}

    ${rest.length
      ? html`<section class="section section--tight section--alt">
          <div class="wrap">
            <h2 class="work-section-head">${c.gallery_heading || `More ${c.title.toLowerCase()}`}</h2>
            ${gallery(rest)}
          </div>
        </section>`
      : ""}

    ${enquiry({ category: c, brand, values, errors, sent })}
  </article>`;
}

/** The case studies under a service, as tiles with the name over the picture. */
function caseStrip(cases) {
  return html`
  <section class="section section--tight">
    <div class="wrap">
      <h2 class="work-section-head">Recent nights</h2>
      <ul class="case-strip">
        ${cases.map((k) => html`<li>
          <a class="case-tile" href="/occasions/${k.slug}">
            <span class="case-tile__media">
              ${k.hero
                ? image({ srcset: k.hero.srcset, alt: "",
                          sizes: "(min-width: 60rem) 33vw, 80vw",
                          width: k.hero.width, height: k.hero.height })
                : mediaPlaceholder(k.title)}
            </span>
            <span class="case-tile__label">
              <span class="case-tile__name">${k.title}</span>
              <span class="case-tile__note">${k.kicker}</span>
            </span>
          </a>
        </li>`)}
      </ul>
    </div>
  </section>`;
}

/* --- A case study --------------------------------------------------------- */

function caseStudy({ category: c, brand, values = {}, errors = {}, sent = false }) {
  const hero = c.images.find((i) => i.featured) || c.images[0] || null;
  const rest = c.images.filter((i) => i !== hero);
  const parent = c.parent_category;

  return html`
  <article class="work">
    <section class="section section--tight section--flush-bottom">
      <div class="wrap">
        <nav class="crumbs" aria-label="Breadcrumb">
          <ol>
            <li><a href="/occasions">Occasions</a></li>
            ${parent ? html`<li><a href="/occasions/${parent.slug}">${parent.title}</a></li>` : ""}
            <li><span aria-current="page">${c.title}</span></li>
          </ol>
        </nav>
      </div>
    </section>

    <section class="section section--tight">
      <div class="wrap case-head">
        <div class="case-head__text">
          <span class="case-head__kicker">
            ${c.kicker}${c.client ? html` &middot; ${c.client}` : ""}
          </span>
          <h1>${c.title}</h1>
          <p class="lede">${c.lede}</p>
          ${String(c.body || "").split("\n\n").map((p) => html`<p>${p}</p>`)}
          ${c.made.length
            ? html`<ul class="case-head__made">${c.made.map((m) => html`<li>${m}</li>`)}</ul>`
            : ""}
        </div>
        ${hero
          ? html`<div class="case-head__media">
              ${image({ srcset: hero.srcset, alt: hero.alt,
                        sizes: "(min-width: 60rem) 45vw, 100vw",
                        width: hero.width, height: hero.height,
                        loading: "eager", fetchpriority: "high" })}
            </div>`
          : ""}
      </div>
    </section>

    ${rest.length
      ? html`<section class="section section--tight section--alt">
          <div class="wrap">
            <h2 class="work-section-head">${c.gallery_heading || `${c.title}, in full`}</h2>
            ${gallery(rest)}
          </div>
        </section>`
      : ""}

    ${enquiry({
      category: parent ? { ...c, slug: parent.slug, title: parent.title } : c,
      brand,
      heading: "Something like this?",
      values, errors, sent,
    })}
  </article>`;
}

/* --- Enquiry -------------------------------------------------------------- */

/**
 * What each occasion actually needs to be asked.
 *
 * A wedding needs a venue and a guest count; an airport welcome needs a flight
 * and a name for the ribbon, and asking it for a venue would be daft. So the
 * form is per occasion rather than one form with half its fields greyed out.
 */
const FIELDS = {
  weddings: [
    ["event_date", "Wedding date", "date"],
    ["venue", "Venue", "text"],
    ["guests", "Roughly how many guests", "text"],
  ],
  "wedding-cakes": [
    ["event_date", "Date you need it", "date"],
    ["venue", "Where it's going", "text"],
    ["guests", "How many people it needs to feed", "text"],
  ],
  celebrations: [
    ["event_date", "Date", "date"],
    ["venue", "Where", "text"],
    ["guests", "How many guests", "text"],
  ],
  "airport-welcomes": [
    ["event_date", "Arrival date", "date"],
    ["venue", "Flight number, if you have it", "text"],
    ["guests", "Name for the ribbon", "text"],
  ],
  events: [
    ["event_date", "Event date", "date"],
    ["venue", "Venue", "text"],
    ["guests", "How many guests", "text"],
  ],
};

const HINTS = {
  "airport-welcomes": {
    guests: "This is what we print — “Karibu Kenya” and then their name.",
    event_date: "Tell us the landing time in the message if you know it.",
  },
  events: { guests: "Two hundred is an ordinary night for us." },
  "wedding-cakes": { guests: "A rough number is fine — it decides the tiers." },
};

function enquiry({ category: c, brand, heading = null, values = {}, errors = {}, sent = false }) {
  if (sent) {
    return html`
    <section class="section section--tight section--invert on-invert" id="enquire">
      <div class="wrap column">
        <h2 class="work-section-head">Thank you</h2>
        <p class="lede">
          That's with us. We answer enquiries within one working day, usually
          the same morning. If it's urgent, ring the number in your confirmation
          email and say what it's about.
        </p>
        <div class="btn-row">
          <a class="btn btn--outline" href="/occasions">See the other work</a>
        </div>
      </div>
    </section>`;
  }

  const fields = FIELDS[c.slug] || FIELDS.events;
  const hints = HINTS[c.slug] || {};

  return html`
  <section class="section section--tight section--invert on-invert" id="enquire">
    <div class="wrap enquire">
      <div class="enquire__pitch">
        <h2>${heading || c.enquiry_heading || `Tell us about it`}</h2>
        <p>
          There's no price list for this. Tell us the date and roughly what
          you're imagining and we'll come back with a real number — not a range
          that turns into a different number later.
        </p>
        <p class="enquire__aside">
          Prefer to talk?
          ${brand.whatsapp ? html`<a href="${brand.whatsapp}" target="_blank" rel="noopener">WhatsApp us</a> or ` : ""}
          <a href="mailto:${brand.email}">${brand.email}</a>.
        </p>
      </div>

      <form class="enquire__form" method="post" action="/occasions/${c.slug}#enquire" novalidate>
        ${Object.keys(errors).length
          ? html`<p class="notice notice--bad" role="alert">
              Some details need another look. They're marked below.
            </p>`
          : ""}

        <div class="ck-grid">
          ${field({ name: "name", label: "Your name", value: values.name,
                    error: errors.name, required: true, autocomplete: "name" })}
          ${field({ name: "email", label: "Email", value: values.email,
                    error: errors.email, required: true, type: "email",
                    autocomplete: "email" })}
          ${field({ name: "phone", label: "Phone", value: values.phone,
                    error: errors.phone, type: "tel", autocomplete: "tel",
                    inputmode: "tel" })}
          ${fields.map(([name, label, type]) => field({
            name, label, type,
            value: values[name],
            error: errors[name],
            hint: hints[name] || "",
          }))}
        </div>

        ${field({ name: "message", label: "What are you imagining?",
                  value: values.message, error: errors.message, rows: 5,
                  hint: "Colours, a photograph you've seen, a budget you're working to — anything helps." })}

        <!-- Hidden from people, filled in by naive bots. -->
        <div class="visually-hidden" aria-hidden="true">
          <label for="f-company">Company</label>
          <input id="f-company" name="company" type="text" tabindex="-1" autocomplete="off">
        </div>

        <button class="btn btn--outline" type="submit">Send the enquiry</button>
      </form>
    </div>
  </section>`;
}

module.exports = { occasions, service, caseStudy, gallery, caseStrip, FIELDS };
