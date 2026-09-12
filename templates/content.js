"use strict";

const { html, raw } = require("../server/render");
const { pageHead } = require("./shop");
const { format } = require("../server/money");
const { field } = require("./checkout");

/**
 * Content pages.
 *
 * Deliberately small: a heading, a lede, and a column of blocks. Two of those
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

module.exports = { page, contact };
