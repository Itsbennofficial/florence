"use strict";

const { html, raw, jsonScript } = require("../server/render");
const { config } = require("../server/config");
const { image, mediaPlaceholder } = require("./components");
const { format } = require("../server/money");
const { pageHead } = require("./shop");

/* --- Small pieces --------------------------------------------------------- */

function field({ name, label, value = "", error = null, type = "text", required = false,
                 hint = "", autocomplete, inputmode, min, max, rows = 0, options = null }) {
  const id = `f-${name}`;
  const describedBy = [error ? `${id}-err` : null, hint ? `${id}-hint` : null]
    .filter(Boolean).join(" ");

  const control = options
    ? html`<select class="field ${error ? "field--bad" : ""}" id="${id}" name="${name}"
                   ${required ? raw("required") : ""}
                   ${describedBy ? raw(`aria-describedby="${describedBy}"`) : ""}>
        ${options.map((o) => html`<option value="${o.value}" ${o.value === value ? raw("selected") : ""}>
          ${o.label}
        </option>`)}
      </select>`
    : rows
      ? html`<textarea class="field ${error ? "field--bad" : ""}" id="${id}" name="${name}"
                       rows="${rows}"
                       ${describedBy ? raw(`aria-describedby="${describedBy}"`) : ""}>${value}</textarea>`
      : html`<input class="field ${error ? "field--bad" : ""}" id="${id}" name="${name}"
                    type="${type}" value="${value}"
                    ${required ? raw("required") : ""}
                    ${autocomplete ? raw(`autocomplete="${autocomplete}"`) : ""}
                    ${inputmode ? raw(`inputmode="${inputmode}"`) : ""}
                    ${min ? raw(`min="${min}"`) : ""}
                    ${max ? raw(`max="${max}"`) : ""}
                    ${describedBy ? raw(`aria-describedby="${describedBy}"`) : ""}>`;

  return html`<div class="formfield ${error ? "formfield--bad" : ""}">
    <label for="${id}">${label}${required ? html`<span aria-hidden="true"> *</span>` : ""}</label>
    ${control}
    ${hint ? html`<p class="formfield__hint" id="${id}-hint">${hint}</p>` : ""}
    ${error ? html`<p class="formfield__error" id="${id}-err">${error}</p>` : ""}
  </div>`;
}

function lineRow(l, currency) {
  return html`<li class="ck-line">
    <div class="ck-line__media">
      ${l.srcset ? image({ srcset: l.srcset, alt: l.alt, sizes: "5rem" }) : mediaPlaceholder(l.title)}
    </div>
    <div class="ck-line__body">
      <span class="ck-line__title">${l.title}</span>
      <span class="ck-line__meta">${l.variant_label} &times; ${l.qty}</span>
      ${l.design_token ? html`<span class="ck-line__meta">Your design</span>` : ""}
    </div>
    <span class="ck-line__total">
      ${l.line_minor !== null ? format(l.line_minor, currency) : "—"}
    </span>
  </li>`;
}

/* --- Fulfilment blocks ---------------------------------------------------- */

/**
 * Each fulfilment group asks only for what it needs. A posted card needs a
 * postal address and no delivery date; a bouquet needs a Nairobi zone and a
 * date; an eCard needs an inbox. Asking every question of every basket is how
 * a checkout gets abandoned.
 */
function groupBlock(g, { values, errors, currency, destinations, signedIn }) {
  const p = `${g.kind}_`;
  const v = values.fulfilment?.[g.kind] || {};
  const err = (k) => errors[`${p}${k}`] || null;
  const addressable = g.kind === "delivery" || g.kind === "post";

  return html`<fieldset class="ck-group">
    <legend>
      <span class="ck-group__label">${g.label}</span>
      <span class="ck-group__count">${g.lines.length} item${g.lines.length === 1 ? "" : "s"}</span>
    </legend>
    <p class="ck-group__note">${g.note}</p>

    <ul class="ck-group__items">
      ${g.lines.map((l) => html`<li>${l.title} — ${l.variant_label} &times; ${l.qty}</li>`)}
    </ul>

    ${g.kind === "delivery" ? deliveryFields({ p, v, err, g, currency }) : ""}
    ${g.kind === "post" ? postFields({ p, v, err, g, currency, destinations }) : ""}
    ${g.kind === "email" ? emailFields({ p, v, err, g }) : ""}
    ${g.kind === "booking" ? bookingFields({ p, v, err, g }) : ""}

    ${signedIn && addressable
      ? html`<label class="ck-save">
          <input type="checkbox" name="${p}save" value="1"
                 ${v.save ? raw("checked") : ""}>
          <span>Save this address to my account for next time</span>
        </label>`
      : ""}
  </fieldset>`;
}

function deliveryFields({ p, v, err, g, currency }) {
  const zoneOptions = [{ value: "", label: "Choose your area…" }].concat(
    g.zones.map((z) => ({
      value: z.code,
      label: z.fee === null
        ? `${z.label} — not priced in ${currency}`
        : `${z.label} — ${format(z.fee, currency)}`,
    }))
  );

  return html`
    <div class="ck-grid">
      ${field({ name: `${p}recipient_name`, label: "Recipient's name", value: v.recipient_name,
                error: err("recipient_name"), required: true, autocomplete: "off" })}
      ${field({ name: `${p}recipient_phone`, label: "Recipient's phone", value: v.recipient_phone,
                error: err("recipient_phone"), required: true, type: "tel", inputmode: "tel",
                hint: "The courier calls this number on arrival." })}
      ${field({ name: `${p}zone`, label: "Delivery area", value: v.zone,
                error: err("zone"), required: true, options: zoneOptions })}
      ${field({ name: `${p}date`, label: "Delivery date", value: v.date || g.earliest,
                error: err("date"), required: true, type: "date", min: g.earliest,
                hint: `Earliest ${g.earliest}.` })}
      ${field({ name: `${p}address`, label: "Street, building or estate", value: v.address,
                error: err("address"), required: true })}
      ${field({ name: `${p}area`, label: "Neighbourhood", value: v.area, error: err("area") })}
      ${field({ name: `${p}landmark`, label: "Landmark", value: v.landmark, error: err("landmark"),
                hint: "Anything that helps the rider find the gate." })}
    </div>
    ${field({ name: `${p}card_message`, label: "Message on the gift card", value: v.card_message,
              error: err("card_message"), rows: 3,
              hint: "Handwritten on a Florence card and sent with the flowers." })}
    ${field({ name: `${p}instructions`, label: "Delivery instructions", value: v.instructions,
              error: err("instructions"), rows: 2 })}`;
}

function postFields({ p, v, err, g, currency, destinations }) {
  const chosen = v.country || "";
  const options = [{ value: "", label: "Choose a country…" }].concat(
    destinations.map((d) => ({ value: d.code, label: d.name }))
  );

  return html`
    ${g.choice
      ? html`<p class="ck-group__rate">
          ${g.choice.label} — ${g.fee === null
            ? html`<strong>not priced in ${currency}</strong>`
            : html`<strong>${format(g.fee, currency)}</strong>`}
          ${g.choice.days_label ? html`, ${g.choice.days_label}` : ""}.
          One postage fee however many cards.
        </p>`
      : html`<p class="ck-group__rate">Choose a country and we'll price the postage.</p>`}

    <div class="ck-grid">
      ${field({ name: `${p}recipient_name`, label: "Recipient's name", value: v.recipient_name,
                error: err("recipient_name"), required: true })}
      ${field({ name: `${p}country`, label: "Country", value: chosen,
                error: err("country"), required: true, options })}
      ${field({ name: `${p}line1`, label: "Address line 1", value: v.line1,
                error: err("line1"), required: true, autocomplete: "address-line1" })}
      ${field({ name: `${p}line2`, label: "Address line 2", value: v.line2,
                error: err("line2"), autocomplete: "address-line2" })}
      ${field({ name: `${p}city`, label: "Town or city", value: v.city,
                error: err("city"), required: true, autocomplete: "address-level2" })}
      ${field({ name: `${p}postcode`, label: "Postcode", value: v.postcode,
                error: err("postcode"), autocomplete: "postal-code" })}
    </div>`;
}

function emailFields({ p, v, err, g }) {
  return html`
    <div class="ck-grid">
      ${field({ name: `${p}recipient_name`, label: "Recipient's name", value: v.recipient_name,
                error: err("recipient_name"), required: true })}
      ${field({ name: `${p}recipient_email`, label: "Recipient's email", value: v.recipient_email,
                error: err("recipient_email"), required: true, type: "email" })}
      ${field({ name: `${p}date`, label: "Send on", value: v.date || g.earliest,
                error: err("date"), required: true, type: "date", min: g.earliest,
                hint: "We send it that morning, Nairobi time." })}
    </div>
    ${field({ name: `${p}message`, label: "Note in the email", value: v.message,
              error: err("message"), rows: 2 })}`;
}

function bookingFields({ p, v, err, g }) {
  return html`
    <div class="ck-grid">
      ${field({ name: `${p}date`, label: "Check-in", value: v.date || g.earliest,
                error: err("date"), required: true, type: "date", min: g.earliest })}
      ${field({ name: `${p}nights`, label: "Nights", value: v.nights || "1",
                error: err("nights"), required: true, type: "number", min: "1", max: "30",
                inputmode: "numeric" })}
      ${field({ name: `${p}guests`, label: "Guests", value: v.guests || "2",
                error: err("guests"), type: "number", min: "1", max: "20", inputmode: "numeric" })}
    </div>
    ${field({ name: `${p}notes`, label: "Anything we should arrange?", value: v.notes,
              error: err("notes"), rows: 2 })}`;
}

/* --- Totals --------------------------------------------------------------- */

function totals(quote) {
  const c = quote.currency;
  const s = quote.settlement;

  return html`<dl class="ck-totals">
    <dt>Subtotal</dt>
    <dd>${format(quote.subtotal_minor, c)}</dd>
    ${quote.groups.filter((g) => g.charged).map((g) => html`
      <dt>${g.label}</dt>
      <dd>${g.fee === null ? "To be confirmed" : format(g.fee, c)}</dd>`)}
    <dt class="ck-totals__grand">Total</dt>
    <dd class="ck-totals__grand">
      ${quote.shippingDecided ? format(quote.total_minor, c) : html`${format(quote.total_minor, c)}+`}
    </dd>
  </dl>
  ${s.converted
    ? html`<p class="ck-settle">
        ${s.amount_minor === null
          ? html`We can't convert to ${s.currency} right now. Switch to a currency we can charge in.`
          : html`Cards are charged in ${s.currency}. You'll be debited
                 <strong>${format(s.amount_minor, s.currency)}</strong> at today's rate.`}
      </p>`
    : ""}`;
}

/* --- Checkout page -------------------------------------------------------- */

function checkout({ quote, currency, values, errors, destinations, provider, problem,
                    signedIn = false }) {
  const anyError = Object.keys(errors).length > 0;

  return html`
  <section class="section section--tight">
    ${pageHead({ title: "CHECKOUT",
                 trail: [{ label: "Home", href: "/" }, { label: "Cart", href: "/cart" },
                         { label: "Checkout" }] })}
    <div class="wrap">
      ${problem ? html`<p class="notice notice--bad" role="alert">${problem}</p>` : ""}
      ${anyError
        ? html`<p class="notice notice--bad" role="alert">
            Some details need another look. They're marked below.
          </p>`
        : ""}

      <form class="ck" method="post" action="/checkout" novalidate>
        <div class="ck__main">
          <fieldset class="ck-group">
            <legend><span class="ck-group__label">Your details</span></legend>
            <p class="ck-group__note">The receipt and any updates go here.</p>
            <div class="ck-grid">
              ${field({ name: "customer_name", label: "Full name", value: values.customer.name,
                        error: errors.customer_name, required: true, autocomplete: "name" })}
              ${field({ name: "customer_email", label: "Email", value: values.customer.email,
                        error: errors.customer_email, required: true, type: "email",
                        autocomplete: "email" })}
              ${field({ name: "customer_phone", label: "Phone", value: values.customer.phone,
                        error: errors.customer_phone, required: true, type: "tel",
                        autocomplete: "tel", inputmode: "tel" })}
            </div>
          </fieldset>

          ${quote.groups.map((g) => groupBlock(g, { values, errors, currency, destinations, signedIn }))}
        </div>

        <aside class="ck__aside">
          <h2 class="ck__aside-title">Your order</h2>
          <ul class="ck-lines">
            ${quote.groups.flatMap((g) => g.lines).map((l) => lineRow(l, currency))}
          </ul>
          ${totals(quote)}

          <button class="btn-text ck__requote" type="submit" name="intent" value="quote"
                  data-requote>Update total</button>

          ${provider.mode === "sandbox"
            ? html`<p class="ck-sandbox" role="status">
                <strong>Test mode.</strong> No card is charged and no money moves.
                Live payments start when the Paystack keys are added.
              </p>`
            : ""}

          <button class="btn btn--block" type="submit" name="intent" value="pay">
            ${quote.shippingDecided
              ? html`Pay ${format(quote.settlement.amount_minor ?? quote.total_minor,
                                  quote.settlement.currency)}`
              : raw("Continue to payment")}
          </button>
          <p class="ck__fineprint">
            You'll confirm everything on the next screen before anything is charged.
          </p>
          <a class="btn-text" href="/cart">Back to cart</a>
        </aside>
      </form>
    </div>
  </section>`;
}

/* --- Sandbox payment page ------------------------------------------------- */

/**
 * Stands in for the gateway's hosted page. It looks nothing like a real
 * payment form on purpose — a convincing fake is a liability and this one
 * exists only so the rest of the flow can be exercised before real keys land.
 */
function sandboxPayment({ order, reference }) {
  return html`
  <section class="section section--tight">
    ${pageHead({ title: "TEST PAYMENT",
                 trail: [{ label: "Home", href: "/" }, { label: "Checkout", href: "/checkout" },
                         { label: "Payment" }] })}
    <div class="wrap column">
      <p class="notice notice--bad" role="status">
        <strong>This is not a payment page.</strong> Paystack is not configured yet,
        so nothing here touches a card or moves money. Choose an outcome to carry on
        testing the order flow.
      </p>

      <dl class="ck-totals">
        <dt>Order</dt><dd>${order.public_id}</dd>
        <dt>Would charge</dt>
        <dd>${format(order.settle_total_minor, order.settle_currency)}</dd>
        <dt>Reference</dt><dd class="mono">${reference}</dd>
      </dl>

      <form class="btn-row" method="post" action="/checkout/sandbox">
        <input type="hidden" name="reference" value="${reference}">
        <button class="btn" type="submit" name="outcome" value="success">
          Simulate a successful payment
        </button>
        <button class="btn btn--ghost" type="submit" name="outcome" value="failed">
          Simulate a failure
        </button>
      </form>
    </div>
  </section>`;
}

/**
 * Pay on the site. Paystack's inline script draws its own form in a popup;
 * this page holds the order under it and a button to reopen it. If the script
 * cannot load (an ad blocker, a slow connection), the hosted page is one click
 * away, so nobody is stranded.
 */
function inlinePayment({ order, reference, accessCode, hostedUrl, publicKey, returnUrl, orderUrl, cancelled }) {
  const boot = { accessCode, publicKey, returnUrl, hostedUrl, orderUrl };
  return html`
  <section class="section section--tight">
    ${pageHead({ title: "PAYMENT",
                 trail: [{ label: "Home", href: "/" }, { label: "Checkout", href: "/checkout" },
                         { label: "Payment" }] })}
    <div class="wrap column" data-pay>
      ${cancelled
        ? html`<p class="notice" role="status">Nothing was charged. Pay when you're ready, or come back to it from your order page.</p>`
        : ""}
      <dl class="ck-totals">
        <dt>Order</dt><dd>${order.public_id}</dd>
        <dt>To pay</dt>
        <dd><strong>${format(order.settle_total_minor, order.settle_currency)}</strong></dd>
        <dt>Reference</dt><dd class="mono">${reference}</dd>
      </dl>
      <p class="pay__status" data-pay-status role="status">Opening the secure payment form&hellip;</p>
      <div class="btn-row">
        <button class="btn" type="button" data-pay-open>Pay ${format(order.settle_total_minor, order.settle_currency)}</button>
        ${hostedUrl ? html`<a class="btn-text" href="${hostedUrl}" data-pay-hosted hidden>Open the payment page instead</a>` : ""}
      </div>
      <p class="formfield__hint">Card, M-PESA and bank transfer, handled by Paystack. Your card details never touch our servers.</p>
      <p><a class="btn-text" href="${orderUrl}">Pay later from your order page</a></p>
    </div>
  </section>
  <script id="pay-boot" type="application/json">${jsonScript(boot)}</script>
  <script type="module" src="/js/pay.js?v=${config.assetVersion}"></script>`;
}

/* --- Confirmation and tracking -------------------------------------------- */

const STATUS_COPY = {
  pending: "We have your order and are waiting on payment.",
  paid: "Paid. We're preparing your order.",
  failed: "The payment didn't go through.",
  cancelled: "This order was cancelled.",
  fulfilled: "Delivered. Thank you.",
};

function orderView({ order, title, intro }) {
  const c = order.currency;
  const groups = Object.entries(order.fulfilment);

  return html`
  <section class="section section--tight">
    ${pageHead({ title, trail: [{ label: "Home", href: "/" }, { label: "Order" }] })}
    <div class="wrap">
      ${intro ? html`<p class="notice" role="status">${intro}</p>` : ""}

      <div class="order">
        <div class="order__main">
          <dl class="order__meta">
            <dt>Order number</dt><dd class="mono">${order.public_id}</dd>
            <dt>Placed</dt><dd>${String(order.created_at).slice(0, 16)}</dd>
            <dt>Status</dt><dd>${STATUS_COPY[order.status] || order.status}</dd>
          </dl>

          ${groups.map(([kind, f]) => html`<section class="order__group">
            <h2>${f.label || kind}</h2>
            <dl class="order__meta">
              ${f.option ? html`<dt>Option</dt><dd>${f.option.label}</dd>` : ""}
              ${f.recipient_name ? html`<dt>For</dt><dd>${f.recipient_name}</dd>` : ""}
              ${f.recipient_phone ? html`<dt>Phone</dt><dd>${f.recipient_phone}</dd>` : ""}
              ${f.recipient_email ? html`<dt>Email</dt><dd>${f.recipient_email}</dd>` : ""}
              ${f.address ? html`<dt>Address</dt><dd>${[f.address, f.area, f.landmark].filter(Boolean).join(", ")}</dd>` : ""}
              ${f.line1 ? html`<dt>Address</dt><dd>${[f.line1, f.line2, f.city, f.postcode, f.country].filter(Boolean).join(", ")}</dd>` : ""}
              ${f.date ? html`<dt>Date</dt><dd>${f.date}</dd>` : ""}
              ${f.nights ? html`<dt>Nights</dt><dd>${f.nights}</dd>` : ""}
              ${f.card_message ? html`<dt>Card message</dt><dd>${f.card_message}</dd>` : ""}
            </dl>
          </section>`)}
        </div>

        <aside class="order__aside">
          <h2 class="ck__aside-title">Items</h2>
          <ul class="ck-lines">
            ${order.items.map((i) => html`<li class="ck-line">
              <div class="ck-line__body">
                <span class="ck-line__title">${i.title}</span>
                <span class="ck-line__meta">${i.variant_label} &times; ${i.qty}</span>
              </div>
              <span class="ck-line__total">${format(i.line_minor, c)}</span>
            </li>`)}
          </ul>
          <dl class="ck-totals">
            <dt>Subtotal</dt><dd>${format(order.subtotal_minor, c)}</dd>
            <dt>Shipping</dt><dd>${format(order.shipping_minor, c)}</dd>
            <dt class="ck-totals__grand">Total</dt>
            <dd class="ck-totals__grand">${format(order.total_minor, c)}</dd>
          </dl>
          ${order.settle_currency !== c
            ? html`<p class="ck-settle">
                Charged in ${order.settle_currency}:
                <strong>${format(order.settle_total_minor, order.settle_currency)}</strong>.
              </p>`
            : ""}
          <a class="btn-text" href="/collections">Continue shopping</a>
        </aside>
      </div>
    </div>
  </section>`;
}

function trackForm({ error }) {
  return html`
  <section class="section section--tight">
    ${pageHead({ title: "TRACK AN ORDER",
                 trail: [{ label: "Home", href: "/" }, { label: "Track" }] })}
    <div class="wrap column">
      <p>Your confirmation email has a link straight to your order. If you'd rather
         type it in, both halves are in that email.</p>
      ${error ? html`<p class="notice notice--bad" role="alert">${error}</p>` : ""}
      <form method="get" action="/order">
        ${field({ name: "id", label: "Order number", required: true, hint: "Like FLR-ABC123." })}
        ${field({ name: "token", label: "Order key", required: true })}
        <button class="btn" type="submit">Find my order</button>
      </form>
    </div>
  </section>`;
}

module.exports = { checkout, sandboxPayment, inlinePayment, orderView, trackForm, field, totals };
