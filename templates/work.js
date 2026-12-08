"use strict";

const { html, raw } = require("../server/render");
const { image, mediaPlaceholder, productCard } = require("./components");
const { pageHead } = require("./shop");
const { field } = require("./checkout");

/**
 * Florence's event work: weddings, cakes, birthdays, airport welcomes and the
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

/**
 * A hub of services: Occasions for people, Work With Us for brands. Same
 * alternating layout either way; only the words and the list differ.
 */
function hub({ title, crumb, subtitle, services, extra = "" }) {
  return html`
  <section class="section section--tight">
    ${pageHead({
      title,
      subtitle,
      trail: [{ label: "Home", href: "/" }, { label: crumb }],
    })}
    <div class="wrap">
      <ul class="occasion-list">
        ${services.map((s, i) => html`<li class="occasion ${i % 2 ? "occasion--flip" : ""}" data-reveal>
          <a class="occasion__media" href="${s.href}" tabindex="-1" aria-hidden="true">
            ${s.hero
              ? image({ srcset: s.hero.srcset, alt: "", sizes: "(min-width: 60rem) 50vw, 100vw",
                        width: s.hero.width, height: s.hero.height })
              : mediaPlaceholder(s.title)}
          </a>
          <div class="occasion__body">
            <span class="occasion__kicker">${s.kicker}</span>
            <h2 class="occasion__title">
              <a href="${s.href}">${s.title}</a>
            </h2>
            <p class="occasion__lede">${s.lede}</p>
            <span class="occasion__cta">${s.cta || "See the work"}</span>
          </div>
        </li>`)}
      </ul>
    </div>
  </section>
  ${extra}`;
}

function occasions({ services }) {
  return hub({
    title: "OCCASIONS",
    crumb: "Occasions",
    subtitle: "The days people plan for and the ones they don't. Everything here is quoted, not priced. Tell us what you're doing and we'll come back with a number.",
    services,
  });
}

function workWithUs({ services, partners = [], quote }) {
  return hub({
    title: "WORK WITH US",
    crumb: "Work with us",
    subtitle: "Brands, agencies and companies: the events we've dressed, the hampers and gifts we make to order and a quote for anything else.",
    services: [...services, quote],
    extra: partners.length ? partnersBlock(partners) : "",
  });
}

/** The logos of the brands Florence has worked with, each with a line on who they are. */
function partnersBlock(partners, { heading = "Who we've worked with" } = {}) {
  return html`
  <section class="section section--tight section--alt" id="partners">
    <div class="wrap">
      <h2 class="work-section-head">${heading}</h2>
      <ul class="partner-list">
        ${partners.map((p) => html`<li class="partner">
          <span class="partner__logo">
            <img src="${p.src}" alt="${p.name}" width="${p.w}" height="${p.h}" loading="lazy">
          </span>
          <span class="partner__body">
            <span class="partner__name">${p.href ? html`<a href="${p.href}">${p.name}</a>` : p.name}</span>
            ${p.blurb ? html`<span class="partner__blurb">${p.blurb}</span>` : ""}
          </span>
        </li>`)}
      </ul>
    </div>
  </section>`;
}

/* --- A service ------------------------------------------------------------ */

function sectionCrumb(c) {
  return c.section === "work"
    ? { label: "Work with us", href: "/work-with-us" }
    : { label: "Occasions", href: "/occasions" };
}

function service({ category: c, brand, values = {}, errors = {}, sent = false,
                   products = [], currency = null, partners = [] }) {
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
                               sectionCrumb(c),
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

    ${products.length
      ? html`<section class="section section--tight">
          <div class="wrap">
            <h2 class="work-section-head">${c.gallery_heading || "What we make"}</h2>
            <div class="product-grid">
              ${products.map((p) => productCard(p, currency))}
            </div>
          </div>
        </section>`
      : ""}

    ${partners.length ? partnersBlock(partners, { heading: c.gallery_heading || "Who we've worked with" }) : ""}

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
      <h2 class="work-section-head">The gigs</h2>
      <ul class="case-strip">
        ${cases.map((k) => html`<li>
          <a class="case-tile" href="${k.href}">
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
            <li><a href="${sectionCrumb(c).href}">${sectionCrumb(c).label}</a></li>
            ${parent ? html`<li><a href="${parent.href}">${parent.title}</a></li>` : ""}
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
      category: parent ? { ...c, slug: parent.slug, title: parent.title, href: parent.href } : c,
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
 * and a name for the ribbon and asking it for a venue would be daft. So the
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
  partnerships: [
    ["event_date", "Event date", "date"],
    ["venue", "Venue", "text"],
    ["guests", "How many guests", "text"],
  ],
  graduations: [
    ["event_date", "Graduation date", "date"],
    ["venue", "University or venue", "text"],
    ["guests", "Who it's for and their colours", "text"],
  ],
  corporate: [
    ["event_date", "Date you need them by", "date"],
    ["venue", "Company and delivery address", "text"],
    ["guests", "How many and a budget per head", "text"],
  ],
  "custom-flowers": [
    ["event_date", "Date you need them", "date"],
    ["venue", "Delivery address or area", "text"],
    ["guests", "Occasion and colours", "text"],
  ],
  "custom-card": [
    ["event_date", "Date you need it", "date"],
    ["venue", "Size and style", "text"],
    ["guests", "Who it's for", "text"],
  ],
  "christmas-installation": [
    ["event_date", "When you'd like it up", "date"],
    ["venue", "Where: business name and area", "text"],
    ["guests", "The space: shopfront, salon, office, home", "text"],
  ],
  quote: [
    ["event_date", "Date", "date"],
    ["venue", "Where", "text"],
    ["guests", "How many or how much", "text"],
  ],
};

/**
 * The stand-alone request forms: a custom bouquet, a card written for you,
 * and a quote for anything that doesn't fit a page. They share the enquiry
 * machinery, so each is a category in name only.
 */
const REQUESTS = {
  "custom-flowers": {
    slug: "custom-flowers",
    href: "/flowers/custom",
    section: "occasions",
    title: "Custom flowers",
    crumb: [{ label: "Flowers", href: "/collections" }, { label: "Custom" }],
    kicker: "Made to your brief",
    lede: "Tell us the colours, the size, the occasion and the budget and we'll build the arrangement around it.",
    points: [
      "Any colour story, any size, wrapped or boxed",
      "A photograph you've seen: send it and we'll match it",
      "Priced before we cut a single stem",
      "Same-day in Nairobi if we hear from you before noon",
    ],
    enquiry_heading: "Describe the flowers",
    message_label: "What are you imagining?",
    message_hint: "Colours, flowers you love or hate, a budget you're working to, a photograph link. Anything helps.",
  },
  "custom-card": {
    slug: "custom-card",
    href: "/cards/custom",
    section: "occasions",
    title: "Custom card",
    crumb: [{ label: "Cards", href: "/cards" }, { label: "Custom" }],
    kicker: "Written and printed for you",
    lede: "Give us your specifications and the message you want inside and we'll design, print and send the card, on its own or with flowers.",
    points: [
      "Your words, written out by us and printed on card",
      "A6, A5, A3 or postcard, in any of our papers",
      "Photographs and a logo if you want them on it",
      "Or design it yourself, free, in the card studio",
    ],
    enquiry_heading: "Tell us about the card",
    message_label: "The message and how you'd like it to look",
    message_hint: "Write the message exactly as you want it printed. Then colours, style and anything else we should know.",
    aside: { label: "Design it yourself instead", href: "/cards" },
  },
  "christmas-installation": {
    slug: "christmas-installation",
    href: "/christmas/installation",
    section: "occasions",
    title: "Christmas installation",
    crumb: [{ label: "Christmas", href: "/christmas" }, { label: "Installation" }],
    kicker: "We bring it, we put it up",
    lede: "Bows over the door, garlands along the windows, boxes floating from the ceiling and a tree at the entrance. Tell us about the space and we'll dress it for the season.",
    points: [
      "Shopfronts, salons, offices and homes",
      "Pick the pieces yourself or let us suggest the mix",
      "Priced in writing before anything goes up",
      "Velvet bow from Ksh 1,800, trees from Ksh 3,200",
    ],
    enquiry_heading: "Tell us about the space",
    pitch: "The pieces have prices on the Christmas page. What we need from you is the space: how big, which walls and windows, and when you want it ready. We'll come back with one number for the pieces and the installation.",
    message_label: "The space and what you'd like",
    message_hint: "Shop size, the windows and doors you want dressed, colours you'd like, any pieces you've picked. Photos help: send them on WhatsApp.",
    aside: { label: "See the pieces and prices", href: "/christmas" },
  },
  quote: {
    slug: "quote",
    href: "/work-with-us/quote",
    section: "work",
    title: "Custom order quote",
    crumb: [{ label: "Work with us", href: "/work-with-us" }, { label: "Custom order quote" }],
    kicker: "For anything that doesn't fit a page",
    lede: "A hundred bouquets on one morning, a florist on site for a shoot, flowers on a retainer. Tell us what it is and we'll price it.",
    points: [
      "One number, in writing, before you commit",
      "Repeat orders and retainers welcome",
      "We can invoice a company and deliver anywhere we can drive",
      "Answered within one working day",
    ],
    enquiry_heading: "What do you need?",
    message_label: "Describe the order",
    message_hint: "What, how many, when, where. A budget if you have one.",
  },
};

/** A request page: a short pitch, four points, the form. */
function request({ req: r, brand, values = {}, errors = {}, sent = false, picked = null }) {
  return html`
  <article class="work">
    <section class="section section--tight">
      ${pageHead({ title: r.title.toUpperCase(), subtitle: r.lede,
                   trail: [{ label: "Home", href: "/" }, ...r.crumb] })}
      <div class="wrap work-intro">
        <div class="work-intro__text">
          <p class="lede"><strong>${r.kicker}</strong></p>
          ${r.aside ? html`<p><a class="btn-text" href="${r.aside.href}">${r.aside.label}</a></p>` : ""}
          ${picked ? html`<figure class="picked">
            ${image({ srcset: picked.widths, alt: picked.note || `Design ${picked.ref}`, sizes: "10rem",
                      width: picked.natural.w, height: picked.natural.h, loading: "eager" })}
            <figcaption>
              <span class="label">You picked No. ${picked.ref}</span>
              ${picked.priceLabel ? html`<span>${picked.priceLabel}</span>` : html`<span>We'll price it for you</span>`}
              ${picked.note ? html`<span class="picked__note">${picked.note}</span>` : ""}
              <a href="/catalogue">Change it</a>
            </figcaption>
          </figure>` : ""}
        </div>
        <aside class="work-made">
          <h2>How it works</h2>
          <ul>${r.points.map((m) => html`<li>${m}</li>`)}</ul>
        </aside>
      </div>
    </section>
    ${enquiry({
      category: picked
        ? { ...r, pitch: "You've picked a design from the catalogue. Tell us the date, where it's going and anything you'd change, and we'll confirm the price with delivery." }
        : r,
      brand, values, errors, sent })}
  </article>`;
}

const HINTS = {
  "airport-welcomes": {
    guests: "This is what we print — “Karibu Kenya” and then their name.",
    event_date: "Tell us the landing time in the message if you know it.",
  },
  partnerships: { guests: "Two hundred is an ordinary night for us." },
  corporate: { guests: "Fifty hampers at two thousand a head, for instance." },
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
          <a class="btn btn--outline" href="${c.section === "work" ? "/work-with-us" : "/occasions"}">See the other work</a>
        </div>
      </div>
    </section>`;
  }

  const fields = FIELDS[c.slug] || FIELDS.partnerships;
  const hints = HINTS[c.slug] || {};

  return html`
  <section class="section section--tight section--invert on-invert" id="enquire">
    <div class="wrap enquire">
      <div class="enquire__pitch">
        <h2>${heading || c.enquiry_heading || `Tell us about it`}</h2>
        <p>
          ${c.pitch || html`There's no price list for this. Tell us the date and roughly what
          you're imagining and we'll come back with a real number, not a range
          that turns into a different number later.`}
        </p>
        <p class="enquire__aside">
          Prefer to talk?
          ${brand.whatsapp ? html`<a href="${brand.whatsapp}" target="_blank" rel="noopener">WhatsApp us</a> or ` : ""}
          <a href="mailto:${brand.email}">${brand.email}</a>.
        </p>
      </div>

      <form class="enquire__form" method="post" action="${c.href}#enquire" novalidate>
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

        ${field({ name: "message", label: c.message_label || "What are you imagining?",
                  value: values.message, error: errors.message, rows: 5,
                  hint: c.message_hint || "Colours, a photograph you've seen, a budget you're working to. Anything helps." })}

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

module.exports = { occasions, workWithUs, partnersBlock, service, caseStudy, request,
                   gallery, caseStrip, FIELDS, REQUESTS };
