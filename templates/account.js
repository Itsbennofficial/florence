"use strict";

const { html, raw } = require("../server/render");
const { pageHead } = require("./shop");
const { field } = require("./checkout");
const { format } = require("../server/money");

/**
 * The customer's account.
 *
 * One page rather than a set of them: a flower shop's account has four short
 * lists in it, and splitting those across four screens would be more
 * navigation than content.
 */

const MONTHS = ["January", "February", "March", "April", "May", "June",
                "July", "August", "September", "October", "November", "December"];

const OCCASIONS = ["Birthday", "Anniversary", "Mother's Day", "Father's Day",
                   "Valentine's Day", "Christmas", "Graduation", "Just because"];

const LEADS = [
  [0, "On the day"], [1, "1 day before"], [3, "3 days before"],
  [7, "A week before"], [14, "2 weeks before"], [30, "A month before"],
];

/* --- Sign in -------------------------------------------------------------- */

function signIn({ email, error, sent }) {
  if (sent) {
    return html`
    <section class="section section--tight">
      ${pageHead({ title: "CHECK YOUR EMAIL",
                   trail: [{ label: "Home", href: "/" }, { label: "Sign in" }] })}
      <div class="wrap column">
        <p class="notice" role="status">
          If ${email} has an account or has ordered from us, a sign-in link is
          on its way. It works once and expires in 20 minutes.
        </p>
        <p class="prose__note">
          Nothing arrived? Check the spam folder, then
          <a class="btn-text" href="/account">try again</a>.
        </p>
      </div>
    </section>`;
  }

  return html`
  <section class="section section--tight">
    ${pageHead({ title: "SIGN IN",
                 subtitle: "No password. We email you a link.",
                 trail: [{ label: "Home", href: "/" }, { label: "Sign in" }] })}
    <div class="wrap column">
      <p>
        Your orders, your saved addresses, the cards you've designed, and any
        occasion reminders you've set — all in one place. Enter your email and
        we'll send a link that signs you in.
      </p>
      <form method="post" action="/account/signin" novalidate class="contact__form">
        ${error ? html`<p class="notice notice--bad" role="alert">${error}</p>` : ""}
        ${field({ name: "email", label: "Email", value: email, required: true,
                  type: "email", autocomplete: "email" })}
        <button class="btn" type="submit">Email me a link</button>
      </form>
      <p class="prose__note">
        Just want to check on one order? You don't need an account —
        <a class="btn-text" href="/order">track it here</a>.
      </p>
    </div>
  </section>`;
}

/* --- The account page ----------------------------------------------------- */

function account({ account: acc, orders, designs, addresses, reminders, notice, errors = {} }) {
  return html`
  <section class="section section--tight">
    ${pageHead({ title: "YOUR ACCOUNT", subtitle: acc.email,
                 trail: [{ label: "Home", href: "/" }, { label: "Account" }] })}
    <div class="wrap">
      ${notice ? html`<p class="notice" role="status">${notice}</p>` : ""}

      <div class="acct">
        <section class="acct__block">
          <h2>Orders</h2>
          ${orders.length
            ? html`<ul class="acct__list">
                ${orders.map((o) => html`<li class="acct__row">
                  <a class="acct__row-main" href="/order/${o.public_id}/${o.token}">
                    <span class="mono">${o.public_id}</span>
                    <span class="acct__row-meta">${String(o.created_at).slice(0, 10)}</span>
                  </a>
                  <span class="acct__row-meta">${statusLabel(o)}</span>
                  <span class="acct__row-amount">${format(o.total_minor, o.currency)}</span>
                </li>`)}
              </ul>`
            : html`<p class="acct__empty">
                Nothing yet. <a class="btn-text" href="/collections">Have a look around</a>.
              </p>`}
        </section>

        <section class="acct__block">
          <h2>Your cards</h2>
          ${designs.length
            ? html`<ul class="acct__list">
                ${designs.map((d) => html`<li class="acct__row">
                  <span class="acct__row-main">
                    ${d.template_title}
                    <span class="acct__row-meta">last edited ${String(d.updated_at).slice(0, 10)}</span>
                  </span>
                  <a class="btn-text" href="/cards/${d.template_slug}/design?from=${d.token}">
                    Send again
                  </a>
                </li>`)}
              </ul>`
            : html`<p class="acct__empty">
                Cards you order appear here, ready to send again.
                <a class="btn-text" href="/cards">Design one</a>.
              </p>`}
        </section>

        <section class="acct__block">
          <h2>Saved addresses</h2>
          ${addresses.length
            ? html`<ul class="acct__list">
                ${addresses.map((a) => html`<li class="acct__row">
                  <span class="acct__row-main">
                    ${a.label || "Address"}
                    <span class="acct__row-meta">${addressLine(a)}</span>
                  </span>
                  <form method="post" action="/account/address/delete">
                    <input type="hidden" name="id" value="${a.id}">
                    <button class="btn-text" type="submit">Remove</button>
                  </form>
                </li>`)}
              </ul>`
            : html`<p class="acct__empty">
                No saved addresses yet. Tick the box at checkout and the address
                will be here next time.
              </p>`}
        </section>

        <section class="acct__block">
          <h2>Occasion reminders</h2>
          <p class="acct__lede">
            We'll email you before a date so it doesn't arrive by surprise.
          </p>
          ${reminders.length
            ? html`<ul class="acct__list">
                ${reminders.map((r) => html`<li class="acct__row">
                  <span class="acct__row-main">
                    ${r.occasion} — ${r.name}
                    <span class="acct__row-meta">
                      ${r.day} ${MONTHS[r.month - 1]},
                      ${leadLabel(r.lead_days).toLowerCase()}
                    </span>
                  </span>
                  <form method="post" action="/account/reminder/delete">
                    <input type="hidden" name="id" value="${r.id}">
                    <button class="btn-text" type="submit">Remove</button>
                  </form>
                </li>`)}
              </ul>`
            : ""}

          <form class="acct__form" method="post" action="/account/reminder" novalidate>
            <div class="ck-grid">
              ${field({ name: "name", label: "Who for", value: "",
                        error: errors.name, required: true,
                        hint: "A name you'll recognise in an email." })}
              ${field({ name: "occasion", label: "Occasion", value: "Birthday",
                        options: OCCASIONS.map((o) => ({ value: o, label: o })) })}
              ${field({ name: "day", label: "Day", value: "",
                        error: errors.day, required: true, type: "number",
                        min: "1", max: "31", inputmode: "numeric" })}
              ${field({ name: "month", label: "Month", value: "",
                        error: errors.month, required: true,
                        options: [{ value: "", label: "Choose…" }].concat(
                          MONTHS.map((m, i) => ({ value: String(i + 1), label: m }))) })}
              ${field({ name: "lead", label: "Remind me", value: "7",
                        options: LEADS.map(([v, l]) => ({ value: String(v), label: l })) })}
            </div>
            <button class="btn" type="submit">Add reminder</button>
          </form>
        </section>

        <section class="acct__block">
          <h2>Signing out</h2>
          <form method="post" action="/account/signout">
            <button class="btn btn--ghost" type="submit">Sign out</button>
          </form>
        </section>
      </div>
    </div>
  </section>`;
}

function statusLabel(o) {
  if (o.status === "paid") return "Paid";
  if (o.status === "fulfilled") return "Delivered";
  if (o.status === "cancelled") return "Cancelled";
  return o.payment_state === "failed" ? "Payment failed" : "Awaiting payment";
}

function leadLabel(days) {
  return (LEADS.find(([v]) => v === days) || [null, `${days} days before`])[1];
}

function addressLine(a) {
  const d = a.data || {};
  return [d.address, d.area, d.line1, d.line2, d.city, d.postcode, d.country]
    .filter(Boolean).join(", ");
}

module.exports = { signIn, account, MONTHS, OCCASIONS, LEADS };
