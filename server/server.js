"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const { config } = require("./config");
const { serveStatic } = require("./static");
const { html } = require("./render");
const q = require("./queries");
const money = require("./money");
const fx = require("./fx");
const cartStore = require("./cart");
const context = require("./context");
const { layout } = require("../templates/layout");
const { home } = require("../templates/home");
const shop = require("../templates/shop");

const site = JSON.parse(fs.readFileSync(path.join(config.dataDir, "site.json"), "utf8"));
const hero = JSON.parse(fs.readFileSync(path.join(config.dataDir, "hero.json"), "utf8"));

/* --- Responses ------------------------------------------------------------ */

function sendHtml(res, body, status = 200) {
  const buf = Buffer.from(body, "utf8");
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": buf.length,
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
  });
  res.end(buf);
}

function sendJson(res, value, status = 200) {
  const buf = Buffer.from(JSON.stringify(value), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": buf.length,
    "Cache-Control": "no-store",
  });
  res.end(buf);
}

/**
 * Redirect to a path supplied by the client. Only same-origin absolute paths
 * are honoured — anything else (a scheme, a host, a protocol-relative "//")
 * would turn our own forms into an open redirect.
 */
function redirect(res, target, fallback = "/") {
  const safe =
    typeof target === "string" && /^\/(?!\/)/.test(target) && !target.includes("\\")
      ? target
      : fallback;
  res.writeHead(303, { Location: safe, "Cache-Control": "no-store" });
  res.end();
}

/* --- Request bodies ------------------------------------------------------- */

const MAX_BODY_BYTES = 16 * 1024;

/** Read a urlencoded form body, capped so a large POST cannot exhaust memory. */
function readForm(req) {
  return new Promise((resolve, reject) => {
    const type = String(req.headers["content-type"] || "");
    if (!type.startsWith("application/x-www-form-urlencoded")) {
      resolve(null);
      return;
    }
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("body too large"), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      resolve(new URLSearchParams(Buffer.concat(chunks).toString("utf8")));
    });
    req.on("error", reject);
  });
}

/* --- Page shell ----------------------------------------------------------- */

/** Everything the layout needs that is the same on every page. */
function shell(ctx, url, extra = {}) {
  return {
    nav: site.nav,
    footerContent: site.footer,
    state: {
      announcement: site.announcement,
      cartCount: ctx.cartCount,
      currency: {
        current: ctx.currency,
        available: fx.availableCurrencies(),
        next: url.pathname + (url.search || ""),
      },
    },
    ...extra,
  };
}

/* --- Routes --------------------------------------------------------------- */

function routeHome(req, res, url, ctx) {
  const featured = q.productsByCollection(site.home.featured.collection, ctx.currency, 12);
  sendHtml(res, layout({
    ...shell(ctx, url),
    title: null,
    description: config.brand.tagline,
    overHero: true,
    body: home({
      content: site,
      featured,
      gallery: q.media("gallery", 30),
      clips: q.videosByFile(),
      hero,
      currency: ctx.currency,
    }),
  }));
}

function routeCollectionsIndex(req, res, url, ctx) {
  sendHtml(res, layout({
    ...shell(ctx, url),
    title: "Shop all",
    description: "Every Florence collection — bouquets, cakes and styled stays.",
    body: shop.collectionsIndex({
      collections: q.collectionsWithCovers(ctx.currency),
      currency: ctx.currency,
    }),
  }));
}

function routeCollection(req, res, url, ctx, slug) {
  const c = q.collectionBySlug(slug);
  if (!c) return routeNotFound(req, res, url, ctx);

  sendHtml(res, layout({
    ...shell(ctx, url),
    title: c.title,
    description: c.subtitle || `${c.title} from Florence.`,
    body: shop.collection({
      collection: c,
      products: q.productsByCollection(slug, ctx.currency, 60),
      currency: ctx.currency,
    }),
  }));
}

function routeProduct(req, res, url, ctx, slug) {
  const p = q.productBySlug(slug, ctx.currency);
  if (!p) return routeNotFound(req, res, url, ctx);

  const related = q
    .productsByCollection(p.collection, ctx.currency, 12)
    .filter((r) => r.slug !== p.slug);

  sendHtml(res, layout({
    ...shell(ctx, url),
    title: p.title,
    description: p.description || `${p.title} — ${p.tag}.`,
    body: shop.product({ product: p, related, currency: ctx.currency, content: site }),
  }));
}

function routeCart(req, res, url, ctx) {
  const notices = {
    added: "Added to your cart.",
    updated: "Cart updated.",
    removed: "Item removed.",
  };
  sendHtml(res, layout({
    ...shell(ctx, url),
    title: "Your cart",
    body: shop.cart({
      summary: cartStore.summary(ctx.cart?.id, ctx.currency),
      currency: ctx.currency,
      notice: notices[url.searchParams.get("notice")] || null,
    }),
  }));
}

async function routeCartAdd(req, res, url, ctx) {
  const form = await readForm(req);
  if (!form) return redirect(res, "/collections");

  const productSlug = form.get("product");
  const variantSlug = form.get("variant");
  const next = form.get("next") || "/cart";

  const variantId = q.variantId(productSlug, variantSlug);
  if (!variantId) return redirect(res, `${next}?notice=unavailable`, "/collections");

  const cart = ctx.ensureCart();
  const result = cartStore.addItem(cart.id, variantId, Number(form.get("qty") || 1));
  if (!result.ok) return redirect(res, `${next}?notice=${result.error}`, "/collections");

  return redirect(res, "/cart?notice=added");
}

async function routeCartUpdate(req, res, url, ctx) {
  const form = await readForm(req);
  if (!form || !ctx.cart) return redirect(res, "/cart");

  const variantId = Number(form.get("variant"));
  const qty = Number(form.get("qty"));
  if (!Number.isInteger(variantId)) return redirect(res, "/cart");

  const result = cartStore.setQty(ctx.cart.id, variantId, qty);
  if (!result.ok) return redirect(res, `/cart?notice=${result.error}`);

  return redirect(res, `/cart?notice=${qty === 0 ? "removed" : "updated"}`);
}

async function routeSetCurrency(req, res, url, ctx) {
  const form = await readForm(req);
  const to = form?.get("to");
  if (to && money.isSupported(to)) ctx.setCurrency(to);
  return redirect(res, form?.get("next") || "/");
}

function routeNotFound(req, res, url, ctx) {
  sendHtml(res, layout({
    ...shell(ctx, url),
    title: "Page not found",
    body: html`
      <section class="section">
        <div class="wrap richtext">
          <h1>Page not found</h1>
          <p class="measure richtext__body">
            That page doesn't exist. Try the collections instead.
          </p>
          <div class="btn-row btn-row--center"><a class="btn" href="/collections">Shop all</a></div>
        </div>
      </section>`,
  }), 404);
}

/* --- Routing table -------------------------------------------------------- */

const ROUTES = [
  { method: "GET",  pattern: /^\/$/,                     handler: routeHome },
  { method: "GET",  pattern: /^\/collections$/,          handler: routeCollectionsIndex },
  { method: "GET",  pattern: /^\/collections\/([a-z0-9-]+)$/, handler: routeCollection },
  { method: "GET",  pattern: /^\/products\/([a-z0-9-]+)$/,    handler: routeProduct },
  { method: "GET",  pattern: /^\/cart$/,                 handler: routeCart },
  { method: "POST", pattern: /^\/cart\/add$/,            handler: routeCartAdd },
  { method: "POST", pattern: /^\/cart\/update$/,         handler: routeCartUpdate },
  { method: "POST", pattern: /^\/currency$/,             handler: routeSetCurrency },
  {
    method: "GET",
    pattern: /^\/api\/health$/,
    handler: (req, res) => sendJson(res, { ok: true, currencies: fx.availableCurrencies() }),
  },
];

/* --- Server --------------------------------------------------------------- */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const pathname = url.pathname.replace(/\/{2,}/g, "/").replace(/(.)\/$/, "$1");

  try {
    if (req.method === "GET" || req.method === "HEAD") {
      if (pathname !== "/" && serveStatic(req, res, pathname)) return;
    }

    for (const route of ROUTES) {
      if (route.method !== req.method) continue;
      const m = route.pattern.exec(pathname);
      if (!m) continue;
      const ctx = context.build(req, res);
      return await route.handler(req, res, url, ctx, ...m.slice(1));
    }

    routeNotFound(req, res, url, context.build(req, res));
  } catch (err) {
    const status = err.statusCode || 500;
    console.error(`[error] ${req.method} ${pathname}: ${err.stack || err.message}`);
    if (!res.headersSent) sendHtml(res, "<h1>Something went wrong</h1>", status);
    else res.end();
  }
});

server.listen(config.port, config.host, () => {
  console.log(`[florence] listening on http://${config.host}:${config.port} (${config.env})`);
});
