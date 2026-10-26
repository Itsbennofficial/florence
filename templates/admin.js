"use strict";

const { config } = require("../server/config");

const { html, raw } = require("../server/render");
const { format, CURRENCIES, SUPPORTED } = require("../server/money");

/**
 * The admin.
 *
 * Its own chrome, not the shop's: this is a tool and dressing it in the
 * storefront's typography would cost density that a working screen needs.
 * Same restraint though — square corners, hairlines, one accent, no colour
 * except where a state genuinely needs to be seen.
 */

const NAV = [
  ["/admin", "Overview"],
  ["/admin/orders", "Orders"],
  ["/admin/print", "Print queue"],
  ["/admin/enquiries", "Enquiries"],
  ["/admin/reviews", "Reviews"],
  ["/admin/subscribers", "Subscribers"],
  ["/admin/prices", "Prices"],
  ["/admin/shipping", "Shipping"],
  ["/admin/cards", "Cards"],
  ["/admin/jobs", "Jobs"],
];

function shell({ title, active, body, provider, mail, notice, problem }) {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Florence admin</title>
<meta name="robots" content="noindex, nofollow">
<link rel="stylesheet" href="/styles/admin.css?v=${config.assetVersion}">
</head>
<body class="adm">
<header class="adm__bar">
  <a class="adm__brand" href="/admin">Florence <span>admin</span></a>
  <nav class="adm__nav">
    ${NAV.map(([href, label]) => html`<a class="${active === href ? "is-on" : ""}"
                                          href="${href}">${label}</a>`)}
  </nav>
  <div class="adm__bar-right">
    <a class="adm__link" href="/" target="_blank" rel="noopener">View site</a>
    <form method="post" action="/admin/signout">
      <button class="adm__link" type="submit">Sign out</button>
    </form>
  </div>
</header>

${provider?.mode === "sandbox" || mail?.mode === "file"
  ? html`<div class="adm__warn" role="status">
      ${provider?.mode === "sandbox"
        ? html`<strong>Payments are in sandbox.</strong> ${provider.reason}. No money moves.`
        : ""}
      ${mail?.mode === "file"
        ? html`<strong>Mail is not sending.</strong> ${mail.reason} — messages are
               written to data/mail as .eml files.`
        : ""}
    </div>`
  : ""}

<main class="adm__main">
  <h1 class="adm__title">${title}</h1>
  ${notice ? html`<p class="adm__notice" role="status">${notice}</p>` : ""}
  ${problem ? html`<p class="adm__notice adm__notice--bad" role="alert">${problem}</p>` : ""}
  ${body}
</main>
</body>
</html>`;
}

/* --- Sign in -------------------------------------------------------------- */

function signIn({ error, configured, reason }) {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Florence admin</title>
<meta name="robots" content="noindex, nofollow">
<link rel="stylesheet" href="/styles/admin.css?v=${config.assetVersion}">
</head>
<body class="adm adm--signin">
<main class="adm__signin">
  <h1>Florence <span>admin</span></h1>
  ${!configured
    ? html`<p class="adm__notice adm__notice--bad" role="alert">
        Admin is switched off: ${reason}. Set <code>ADMIN_PASSWORD</code> in the
        service environment to at least 12 characters and restart.
      </p>`
    : html`<form method="post" action="/admin/signin">
        ${error ? html`<p class="adm__notice adm__notice--bad" role="alert">${error}</p>` : ""}
        <label for="pw">Password</label>
        <input id="pw" name="password" type="password" autocomplete="current-password" required>
        <button type="submit">Sign in</button>
      </form>`}
</main>
</body>
</html>`;
}

/* --- Overview ------------------------------------------------------------- */

function overview({ data, actions }) {
  const q = Object.create(null);
  for (const row of data.queue) {
    q[row.kind] = q[row.kind] || {};
    q[row.kind][row.status] = row.n;
  }
  const failed = data.queue.filter((r) => r.status === "failed");

  return html`
  <div class="adm__cards">
    ${card("Orders", [
      ["Total", data.orders.total],
      ["Awaiting payment", data.orders.pending],
      ["Paid", data.orders.paid],
      ["Fulfilled", data.orders.fulfilled],
    ])}
    ${card("Taken", data.orders.revenue.length
      ? data.orders.revenue.map((r) => [r.currency, format(r.total, r.currency)])
      : [["Nothing yet", "—"]])}
    ${card("Print", [
      ["Rendered", data.print.rendered],
      ["Awaiting render", data.print.awaiting],
    ])}
    ${card("Catalogue", [
      ["Products", data.catalog.products],
      ["Variants", data.catalog.variants],
      ["Hand-set prices", data.catalog.manualPrices],
    ])}
    ${card("Enquiries", [
      ["Waiting", data.enquiries.unanswered],
      ["Total", data.enquiries.total],
      ["Won", data.enquiries.won],
    ])}
    ${card("Customers", [
      ["Accounts", data.accounts.total],
      ["Reminders set", data.accounts.reminders],
    ])}
    ${card("Queue", Object.entries(q).length
      ? Object.entries(q).map(([kind, states]) => [
          kind,
          Object.entries(states).map(([s, n]) => `${n} ${s}`).join(", "),
        ])
      : [["Empty", "—"]])}
  </div>

  ${failed.length
    ? html`<p class="adm__notice adm__notice--bad">
        ${failed.map((f) => `${f.n} ${f.kind} job${f.n === 1 ? "" : "s"} failed`).join("; ")}.
        <a href="/admin/jobs">Look at the queue</a>.
      </p>`
    : ""}

  <h2>Exchange rates</h2>
  <p class="adm__note">
    Rates seed any price that has not been set by hand. A stale rate is always
    preferred to no rate, so a failed refresh changes nothing.
  </p>
  <table class="adm__table">
    <thead><tr><th>Currency</th><th class="num">Rate from KES</th><th>Fetched</th></tr></thead>
    <tbody>
      ${SUPPORTED.map((code) => {
        const r = data.fx[code];
        return html`<tr>
          <td>${code}</td>
          <td class="num">${r ? r.rate.toFixed(6) : "—"}</td>
          <td>${r?.fetched_at || (code === "KES" ? "base" : "never")}</td>
        </tr>`;
      })}
    </tbody>
  </table>
  <form class="adm__inline" method="post" action="/admin/fx/refresh">
    <button type="submit">Refresh rates now</button>
  </form>

  <h2>Recent changes</h2>
  ${actions.length
    ? html`<table class="adm__table">
        <thead><tr><th>When</th><th>Action</th><th>Subject</th><th>Detail</th></tr></thead>
        <tbody>
          ${actions.map((a) => html`<tr>
            <td class="mono">${String(a.at).slice(0, 16)}</td>
            <td>${a.action}</td>
            <td class="mono">${a.subject}</td>
            <td class="adm__muted">${a.detail}</td>
          </tr>`)}
        </tbody>
      </table>`
    : html`<p class="adm__note">Nothing changed by hand yet.</p>`}`;
}

function card(title, rows) {
  return html`<section class="adm__card">
    <h2>${title}</h2>
    <dl>
      ${rows.map(([k, v]) => html`<dt>${k}</dt><dd>${v}</dd>`)}
    </dl>
  </section>`;
}

/* --- Orders --------------------------------------------------------------- */

function orders({ rows, status, search, statuses }) {
  return html`
  <form class="adm__filters" method="get" action="/admin/orders">
    <label class="visually-hidden" for="q">Search</label>
    <input id="q" name="q" type="search" value="${search || ""}"
           placeholder="Order number, name or email">
    <label class="visually-hidden" for="status">Status</label>
    <select id="status" name="status">
      <option value="">Any status</option>
      ${statuses.map((s) => html`<option value="${s}" ${s === status ? raw("selected") : ""}>
        ${s}
      </option>`)}
    </select>
    <button type="submit">Filter</button>
    ${status || search ? html`<a class="adm__link" href="/admin/orders">Clear</a>` : ""}
  </form>

  ${rows.length
    ? html`<table class="adm__table">
        <thead><tr>
          <th>Order</th><th>Placed</th><th>Customer</th><th>Items</th>
          <th>Status</th><th class="num">Total</th><th class="num">Charged</th>
        </tr></thead>
        <tbody>
          ${rows.map((o) => html`<tr>
            <td><a class="mono" href="/admin/orders/${o.public_id}">${o.public_id}</a></td>
            <td class="mono">${String(o.created_at).slice(0, 16)}</td>
            <td>${o.customer_name}<br><span class="adm__muted">${o.customer_email}</span></td>
            <td class="num">${o.item_count}</td>
            <td>${statusPill(o)}</td>
            <td class="num">${format(o.total_minor, o.currency)}</td>
            <td class="num">${o.settle_currency === o.currency
              ? html`<span class="adm__muted">same</span>`
              : format(o.settle_total_minor, o.settle_currency)}</td>
          </tr>`)}
        </tbody>
      </table>`
    : html`<p class="adm__note">No orders match.</p>`}`;
}

function statusPill(o) {
  const label = o.status === "pending" && o.payment_state === "failed" ? "payment failed" : o.status;
  const tone = { paid: "good", fulfilled: "good", cancelled: "muted", failed: "bad" }[o.status]
    || (o.payment_state === "failed" ? "bad" : "warn");
  return html`<span class="adm__pill adm__pill--${tone}">${label}</span>`;
}

function orderDetail({ order, statuses }) {
  const c = order.currency;

  return html`
  <p><a class="adm__link" href="/admin/orders">&larr; All orders</a></p>

  <div class="adm__split">
    <div>
      <h2>Items</h2>
      <table class="adm__table">
        <thead><tr><th>Item</th><th>Kind</th><th class="num">Qty</th>
                   <th class="num">Line</th><th>Print</th></tr></thead>
        <tbody>
          ${order.items.map((i) => html`<tr>
            <td>${i.title}<br><span class="adm__muted">${i.variant_label}</span></td>
            <td>${i.group_kind}</td>
            <td class="num">${i.qty}</td>
            <td class="num">${format(i.line_minor, c)}</td>
            <td>${i.print_token
              ? html`<a class="adm__link" href="/admin/print/${i.print_token}">
                  PDF (${Math.round(i.print_bytes / 1024)}kB)
                </a>`
              : i.group_kind === "post"
                ? html`<span class="adm__muted">not rendered</span>`
                : html`<span class="adm__muted">—</span>`}</td>
          </tr>`)}
        </tbody>
      </table>

      <h2>Fulfilment</h2>
      ${Object.entries(order.fulfilment).map(([kind, f]) => html`
        <h3>${f.label || kind}</h3>
        <dl class="adm__dl">
          ${Object.entries(f)
            .filter(([k, v]) => k !== "label" && k !== "option" && k !== "save"
                                && v !== "" && v !== null && v !== undefined)
            .map(([k, v]) => html`<dt>${k.replace(/_/g, " ")}</dt><dd>${String(v)}</dd>`)}
          ${f.option ? html`<dt>option</dt><dd>${f.option.label}</dd>` : ""}
          <dt>fee</dt><dd>${format(f.fee_minor || 0, c)}</dd>
        </dl>`)}

      <h2>Payment</h2>
      <table class="adm__table">
        <thead><tr><th>Reference</th><th>Provider</th><th>Status</th><th class="num">Amount</th></tr></thead>
        <tbody>
          ${order.payments.length
            ? order.payments.map((p) => html`<tr>
                <td class="mono">${p.reference}</td>
                <td>${p.provider}</td>
                <td>${p.status}</td>
                <td class="num">${format(p.amount_minor, p.currency)}</td>
              </tr>`)
            : html`<tr><td colspan="4" class="adm__muted">No payment attempted.</td></tr>`}
        </tbody>
      </table>

      <h2>Events</h2>
      <table class="adm__table adm__table--dense">
        <thead><tr><th>When</th><th>Event</th><th>Status</th><th>Reference</th></tr></thead>
        <tbody>
          ${order.events.map((e) => html`<tr>
            <td class="mono">${String(e.created_at).slice(0, 16)}</td>
            <td>${e.event}</td>
            <td>${e.status}</td>
            <td class="mono adm__muted">${e.reference}</td>
          </tr>`)}
        </tbody>
      </table>

      ${order.jobs.length
        ? html`<h2>Queue</h2>
            <table class="adm__table adm__table--dense">
              <thead><tr><th>Kind</th><th>Key</th><th>Status</th>
                         <th class="num">Tries</th><th>Error</th></tr></thead>
              <tbody>
                ${order.jobs.map((j) => html`<tr>
                  <td>${j.kind}</td>
                  <td class="mono adm__muted">${j.dedupe_key}</td>
                  <td>${j.status}</td>
                  <td class="num">${j.attempts}</td>
                  <td class="adm__muted adm__clip">${j.last_error}</td>
                </tr>`)}
              </tbody>
            </table>`
        : ""}
    </div>

    <aside class="adm__aside">
      <h2>${order.public_id}</h2>
      <dl class="adm__dl">
        <dt>placed</dt><dd class="mono">${String(order.created_at).slice(0, 16)}</dd>
        <dt>status</dt><dd>${statusPill(order)}</dd>
        <dt>payment</dt><dd>${order.payment_state}</dd>
        ${order.paid_at ? html`<dt>paid</dt><dd class="mono">${String(order.paid_at).slice(0, 16)}</dd>` : ""}
        ${order.fulfilled_at
          ? html`<dt>fulfilled</dt><dd class="mono">${String(order.fulfilled_at).slice(0, 16)}</dd>`
          : ""}
        <dt>customer</dt><dd>${order.customer_name}</dd>
        <dt>email</dt><dd>${order.customer_email}</dd>
        <dt>phone</dt><dd>${order.customer_phone}</dd>
      </dl>

      <dl class="adm__dl">
        <dt>subtotal</dt><dd>${format(order.subtotal_minor, c)}</dd>
        <dt>shipping</dt><dd>${format(order.shipping_minor, c)}</dd>
        <dt><strong>total</strong></dt><dd><strong>${format(order.total_minor, c)}</strong></dd>
        ${order.settle_currency !== c
          ? html`<dt>charged</dt>
              <dd>${format(order.settle_total_minor, order.settle_currency)}
                  <span class="adm__muted">@ ${Number(order.settle_rate).toFixed(4)}</span></dd>`
          : ""}
      </dl>

      <h3>Move it on</h3>
      <form class="adm__stack" method="post" action="/admin/orders/${order.public_id}/status">
        <select name="status">
          ${statuses.filter((s) => s !== "paid").map((s) => html`
            <option value="${s}" ${s === order.status ? raw("selected") : ""}>${s}</option>`)}
        </select>
        <button type="submit">Update status</button>
      </form>
      <p class="adm__note">
        Paid isn't in that list on purpose — only a settled payment sets it, or
        an order could enter fulfilment with no money behind it.
      </p>

      <h3>Notes</h3>
      <form class="adm__stack" method="post" action="/admin/orders/${order.public_id}/notes">
        <textarea name="notes" rows="5">${order.admin_notes}</textarea>
        <button type="submit">Save notes</button>
      </form>

      <p><a class="adm__link" href="/order/${order.public_id}/${order.token}" target="_blank"
            rel="noopener">Open the customer's view</a></p>
    </aside>
  </div>`;
}

/* --- Print queue ---------------------------------------------------------- */

function printQueue({ rows, includeDone }) {
  const waiting = rows.filter((r) => !r.print_token);
  const missing = rows.filter((r) => r.missing);

  return html`
  <p class="adm__note">
    Every paid card that needs printing. A row with nothing to download has not
    rendered yet — the reason is in the last column.
  </p>

  <form class="adm__filters" method="get" action="/admin/print">
    <label class="adm__check">
      <input type="checkbox" name="all" value="1" ${includeDone ? raw("checked") : ""}>
      <span>Include fulfilled orders</span>
    </label>
    <button type="submit">Apply</button>
  </form>

  ${waiting.length
    ? html`<p class="adm__notice adm__notice--bad">
        ${waiting.length} card${waiting.length === 1 ? "" : "s"} not rendered.
      </p>`
    : ""}
  ${missing.length
    ? html`<p class="adm__notice adm__notice--bad">
        ${missing.length} rendered file${missing.length === 1 ? " is" : "s are"} no longer
        on disk. Re-render before printing.
      </p>`
    : ""}

  ${rows.length
    ? html`<table class="adm__table">
        <thead><tr>
          <th>Order</th><th>Card</th><th class="num">Qty</th><th>To</th>
          <th>File</th><th>Render</th>
        </tr></thead>
        <tbody>
          ${rows.map((r) => html`<tr>
            <td><a class="mono" href="/admin/orders/${r.public_id}">${r.public_id}</a><br>
                <span class="adm__muted">${String(r.created_at).slice(0, 10)}</span></td>
            <td>${r.title}<br><span class="adm__muted">${r.variant_label}</span></td>
            <td class="num">${r.qty}</td>
            <td>${r.post_to}<br><span class="adm__muted">${r.post_where}</span></td>
            <td>${r.missing
              ? html`<span class="adm__pill adm__pill--bad">file missing</span>`
              : r.print_token
                ? html`<a class="adm__link" href="/admin/print/${r.print_token}">
                    ${r.filename} (${Math.round(r.bytes / 1024)}kB)</a>`
                : html`<span class="adm__muted">—</span>`}</td>
            <td>
              ${r.job_status
                ? html`<span class="adm__pill adm__pill--${
                    r.job_status === "done" ? "good" : r.job_status === "failed" ? "bad" : "warn"
                  }">${r.job_status}</span>`
                : html`<span class="adm__muted">not queued</span>`}
              ${r.last_error
                ? html`<div class="adm__muted adm__clip">${r.last_error}</div>`
                : ""}
              ${r.job_status === "failed"
                ? html`<form method="post" action="/admin/jobs/retry">
                    <input type="hidden" name="id" value="${r.job_id}">
                    <input type="hidden" name="back" value="/admin/print">
                    <button type="submit">Retry</button>
                  </form>`
                : ""}
              ${!r.job_status
                ? html`<form method="post" action="/admin/print/queue">
                    <input type="hidden" name="item" value="${r.item_id}">
                    <button type="submit">Queue it</button>
                  </form>`
                : ""}
              ${r.missing || (r.job_status === "done" && r.print_token)
                ? html`<form method="post" action="/admin/print/rerender">
                    <input type="hidden" name="item" value="${r.item_id}">
                    <button type="submit">${r.missing ? "Re-render" : "Render again"}</button>
                  </form>`
                : ""}
            </td>
          </tr>`)}
        </tbody>
      </table>`
    : html`<p class="adm__note">Nothing waiting to print.</p>`}`;
}

/* --- Enquiries ------------------------------------------------------------ */

const ENQUIRY_FIELDS = [
  ["event_date", "Date"], ["venue", "Venue / flight"], ["guests", "Guests / name"],
];

function enquiries({ rows, status, statuses, counts }) {
  return html`
  <p class="adm__note">
    Enquiries about weddings, cakes, birthdays, airport welcomes and events.
    Every one is emailed as it arrives; this is the copy that cannot be lost to
    a spam folder.
  </p>

  <div class="adm__cards">
    ${card("By status", statuses.map((s) => [
      s, (counts.find((c) => c.status === s) || { n: 0 }).n,
    ]))}
  </div>

  <form class="adm__filters" method="get" action="/admin/enquiries">
    <label class="visually-hidden" for="status">Status</label>
    <select id="status" name="status">
      <option value="">Any status</option>
      ${statuses.map((s) => html`<option value="${s}" ${s === status ? raw("selected") : ""}>
        ${s}
      </option>`)}
    </select>
    <button type="submit">Filter</button>
    ${status ? html`<a class="adm__link" href="/admin/enquiries">Clear</a>` : ""}
  </form>

  ${rows.length
    ? html`<table class="adm__table">
        <thead><tr>
          <th>Reference</th><th>About</th><th>Who</th><th>Details</th>
          <th>Message</th><th>Status</th>
        </tr></thead>
        <tbody>
          ${rows.map((e) => html`<tr>
            <td class="mono">${e.reference}<br>
                <span class="adm__muted">${String(e.created_at).slice(0, 16)}</span></td>
            <td>${e.category}</td>
            <td>${e.name}<br>
                <a class="adm__link" href="mailto:${e.email}">${e.email}</a>
                ${e.phone ? html`<br><span class="adm__muted">${e.phone}</span>` : ""}</td>
            <td class="adm__muted">
              ${ENQUIRY_FIELDS.filter(([k]) => e[k]).map(([k, label]) =>
                html`${label}: ${e[k]}<br>`)}
            </td>
            <td><div class="adm__clip">${e.message}</div></td>
            <td>
              <form class="adm__stack" method="post" action="/admin/enquiries/status">
                <input type="hidden" name="id" value="${e.id}">
                <select name="status">
                  ${statuses.map((s) => html`<option value="${s}"
                    ${s === e.status ? raw("selected") : ""}>${s}</option>`)}
                </select>
                <button type="submit">Set</button>
              </form>
            </td>
          </tr>`)}
        </tbody>
      </table>`
    : html`<p class="adm__note">No enquiries yet.</p>`}`;
}

/* --- Reviews -------------------------------------------------------------- */

function reviews({ rows, status, statuses, counts }) {
  return html`
  <p class="adm__note">
    Reviews written on the site. Nothing shows on the home page until it is set
    to <strong>approved</strong> here; <strong>hidden</strong> keeps it out of
    sight without deleting it.
  </p>

  <div class="adm__cards">
    ${card("By status", statuses.map((s) => [
      s, (counts.find((c) => c.status === s) || { n: 0 }).n,
    ]))}
  </div>

  <form class="adm__filters" method="get" action="/admin/reviews">
    <label class="visually-hidden" for="status">Status</label>
    <select id="status" name="status">
      <option value="">Any status</option>
      ${statuses.map((s) => html`<option value="${s}" ${s === status ? raw("selected") : ""}>
        ${s}
      </option>`)}
    </select>
    <button type="submit">Filter</button>
    ${status ? html`<a class="adm__link" href="/admin/reviews">Clear</a>` : ""}
  </form>

  ${rows.length
    ? html`<table class="adm__table">
        <thead><tr>
          <th>When</th><th>Who</th><th>Stars</th><th>Ordered</th><th>Review</th><th>Status</th>
        </tr></thead>
        <tbody>
          ${rows.map((r) => html`<tr>
            <td class="mono adm__muted">${String(r.created_at).slice(0, 16)}</td>
            <td>${r.name}${r.location ? html`<br><span class="adm__muted">${r.location}</span>` : ""}
                ${r.email ? html`<br><a class="adm__link" href="mailto:${r.email}">${r.email}</a>` : ""}</td>
            <td>${"★".repeat(r.rating)}${"☆".repeat(5 - r.rating)}</td>
            <td class="adm__muted">${r.ordered}</td>
            <td><div class="adm__clip">${r.body}</div></td>
            <td>
              <form class="adm__stack" method="post" action="/admin/reviews/status">
                <input type="hidden" name="id" value="${r.id}">
                <select name="status">
                  ${statuses.map((s) => html`<option value="${s}"
                    ${s === r.status ? raw("selected") : ""}>${s}</option>`)}
                </select>
                <button type="submit">Set</button>
              </form>
            </td>
          </tr>`)}
        </tbody>
      </table>`
    : html`<p class="adm__note">No reviews yet.</p>`}`;
}

/* --- Prices --------------------------------------------------------------- */

function prices({ rows, collections, collection, notice }) {
  return html`
  <p class="adm__note">
    A price you type here is marked as yours and the nightly FX refresh leaves
    it alone. Empty the box to hand that currency back to FX.
  </p>

  <form class="adm__filters" method="get" action="/admin/prices">
    <label class="visually-hidden" for="collection">Collection</label>
    <select id="collection" name="collection">
      <option value="">All collections</option>
      ${collections.map((c) => html`<option value="${c.slug}"
        ${c.slug === collection ? raw("selected") : ""}>${c.title}</option>`)}
    </select>
    <button type="submit">Filter</button>
  </form>

  <form method="post" action="/admin/prices">
    <table class="adm__table adm__table--dense">
      <thead><tr>
        <th>Product</th><th>Variant</th>
        ${SUPPORTED.map((code) => html`<th class="num">${code}</th>`)}
      </tr></thead>
      <tbody>
        ${rows.map((r) => html`<tr>
          <td>${r.title}<br><span class="adm__muted">${r.collection}</span></td>
          <td>${r.label}</td>
          ${SUPPORTED.map((code) => {
            const pr = r.prices[code];
            const dp = CURRENCIES[code].decimals;
            const value = pr ? (pr.amount_minor / 10 ** dp).toFixed(dp) : "";
            return html`<td class="num">
              <input class="adm__price ${pr?.source === "manual" ? "is-manual" : ""}"
                     name="p_${r.variant_id}_${code}" value="${value}"
                     inputmode="decimal" size="8"
                     aria-label="${r.title} ${r.label} in ${code}">
            </td>`;
          })}
        </tr>`)}
      </tbody>
    </table>
    <div class="adm__sticky-actions">
      <button type="submit">Save prices</button>
      <span class="adm__muted">A boxed value in bold is one you set by hand.</span>
    </div>
  </form>`;
}

/* --- Shipping ------------------------------------------------------------- */

function shippingRates({ rows }) {
  return html`
  <p class="adm__note">
    Delivery zones and postage bands, per currency. Same rule as prices: what
    you type is kept, an empty box goes back to FX. Worth setting these by hand
    — converting a small fee rounds up to a whole unit and can read as steep.
  </p>

  <form method="post" action="/admin/shipping">
    <table class="adm__table adm__table--dense">
      <thead><tr>
        <th>Kind</th><th>Code</th><th>Label</th>
        ${SUPPORTED.map((code) => html`<th class="num">${code}</th>`)}
      </tr></thead>
      <tbody>
        ${rows.map((r) => html`<tr>
          <td>${r.kind}</td>
          <td class="mono">${r.code}</td>
          <td>${r.label}</td>
          ${SUPPORTED.map((code) => {
            const rate = r.rates[code];
            const dp = CURRENCIES[code].decimals;
            const value = rate ? (rate.amount_minor / 10 ** dp).toFixed(dp) : "";
            return html`<td class="num">
              <input class="adm__price ${rate?.source === "manual" ? "is-manual" : ""}"
                     name="s_${r.kind}_${r.code}_${code}" value="${value}"
                     inputmode="decimal" size="8"
                     aria-label="${r.label} in ${code}">
            </td>`;
          })}
        </tr>`)}
      </tbody>
    </table>
    <div class="adm__sticky-actions">
      <button type="submit">Save shipping</button>
    </div>
  </form>`;
}

/* --- Cards ---------------------------------------------------------------- */

function cards({ rows, layouts }) {
  return html`
  <p class="adm__note">
    Card templates and their geometry. Sizes are the ordered trim in
    millimetres; bleed is added on every side when the print file is made.
  </p>
  <table class="adm__table">
    <thead><tr>
      <th>Template</th><th>Occasion</th><th>Product</th>
      <th class="num">Trim</th><th class="num">Bleed</th><th class="num">Safe</th>
      <th class="num">Pages</th><th class="num">Zones</th><th class="num">Designs</th>
    </tr></thead>
    <tbody>
      ${rows.map((t) => html`<tr>
        <td>${t.title}<br><span class="adm__muted mono">${t.slug}</span></td>
        <td>${t.occasion}</td>
        <td class="mono">${t.product_slug || "—"}</td>
        <td class="num">${t.width_mm} &times; ${t.height_mm} mm</td>
        <td class="num">${t.bleed_mm} mm</td>
        <td class="num">${t.safe_mm} mm</td>
        <td class="num">${t.pages}</td>
        <td class="num">${t.zones}</td>
        <td class="num">${t.designs}</td>
      </tr>`)}
    </tbody>
  </table>

  <h2>Layouts</h2>
  <p class="adm__note">
    Each page offers "As designed" — the template's own arrangement — plus the
    shared shapes it lists. A layout is retired by removing it from the page's
    list in card_templates.json, which stops it being offered without changing
    a card someone has already bought.
  </p>
  <table class="adm__table adm__table--dense">
    <thead><tr>
      <th>Template</th><th>Page</th><th>Layout</th>
      <th class="num">Text</th><th class="num">Photo</th><th class="num">Sticker</th>
      <th class="num">Chosen by</th>
    </tr></thead>
    <tbody>
      ${layouts.map((l) => html`<tr>
        <td class="adm__muted mono">${l.template}</td>
        <td>${l.page_label}</td>
        <td>${l.label}
          ${l.is_default ? html`<span class="adm__pill adm__pill--muted">default</span>` : ""}
          <br><span class="adm__muted mono">${l.layout}</span></td>
        <td class="num">${l.texts || html`<span class="adm__muted">—</span>`}</td>
        <td class="num">${l.photos || html`<span class="adm__muted">—</span>`}</td>
        <td class="num">${l.stickers || html`<span class="adm__muted">—</span>`}</td>
        <td class="num">${l.chosen_by
          ? html`${l.chosen_by} design${l.chosen_by === 1 ? "" : "s"}`
          : html`<span class="adm__muted">—</span>`}</td>
      </tr>`)}
    </tbody>
  </table>`;
}

/* --- Jobs ----------------------------------------------------------------- */

function jobs({ rows, kind, kinds }) {
  return html`
  <form class="adm__filters" method="get" action="/admin/jobs">
    <label class="visually-hidden" for="kind">Kind</label>
    <select id="kind" name="kind">
      <option value="">Every kind</option>
      ${kinds.map((k) => html`<option value="${k}" ${k === kind ? raw("selected") : ""}>${k}</option>`)}
    </select>
    <button type="submit">Filter</button>
  </form>

  <table class="adm__table adm__table--dense">
    <thead><tr>
      <th class="num">#</th><th>Kind</th><th>Key</th><th>Status</th>
      <th class="num">Tries</th><th>Run after</th><th>Error</th><th></th>
    </tr></thead>
    <tbody>
      ${rows.map((j) => html`<tr>
        <td class="num mono">${j.id}</td>
        <td>${j.kind}</td>
        <td class="mono adm__muted">${j.dedupe_key || "—"}</td>
        <td><span class="adm__pill adm__pill--${
          j.status === "done" ? "good" : j.status === "failed" ? "bad" : "warn"
        }">${j.status}</span></td>
        <td class="num">${j.attempts}/${j.max_attempts}</td>
        <td class="mono">${String(j.run_after).slice(0, 16)}</td>
        <td class="adm__muted adm__clip">${j.last_error}</td>
        <td>${j.status === "failed"
          ? html`<form method="post" action="/admin/jobs/retry">
              <input type="hidden" name="id" value="${j.id}">
              <input type="hidden" name="back" value="/admin/jobs">
              <button type="submit">Retry</button>
            </form>`
          : ""}</td>
      </tr>`)}
    </tbody>
  </table>`;
}

/* --- Subscribers ---------------------------------------------------------- */

function subscribers({ rows, status, counts }) {
  return html`
  <p class="adm__note">
    Sign-ups from the "Join the Florence list" band on the home page and the
    Subscribe box in the footer. Each one is sent a welcome email with an
    unsubscribe link.
  </p>

  <div class="adm__cards">
    ${card("The list", [
      ["subscribed", counts.subscribed],
      ["unsubscribed", counts.unsubscribed],
      ["ever signed up", counts.total],
    ])}
  </div>

  <form class="adm__filters" method="get" action="/admin/subscribers">
    <label class="visually-hidden" for="status">Status</label>
    <select id="status" name="status">
      <option value="">Any status</option>
      ${["subscribed", "unsubscribed"].map((s) => html`<option value="${s}"
        ${s === status ? raw("selected") : ""}>${s}</option>`)}
    </select>
    <button type="submit">Filter</button>
    ${status ? html`<a class="adm__link" href="/admin/subscribers">Clear</a>` : ""}
    <a class="adm__link" href="/admin/subscribers.csv">Download subscribed as CSV</a>
  </form>

  ${rows.length
    ? html`<table class="adm__table">
        <thead><tr><th>Email</th><th>Signed up</th><th>Form</th><th>Status</th></tr></thead>
        <tbody>
          ${rows.map((r) => html`<tr>
            <td><a class="adm__link" href="mailto:${r.email}">${r.email}</a></td>
            <td class="mono">${String(r.created_at).slice(0, 16)}</td>
            <td>${r.source || "—"}</td>
            <td>${r.status}${r.unsubscribed_at
              ? html`<br><span class="adm__muted">${String(r.unsubscribed_at).slice(0, 16)}</span>` : ""}</td>
          </tr>`)}
        </tbody>
      </table>`
    : html`<p class="adm__note">No subscribers yet.</p>`}`;
}

module.exports = {
  shell, signIn, overview, orders, orderDetail, printQueue, enquiries, reviews, subscribers,
  prices, shippingRates, cards, jobs, NAV,
};
