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
const cardsTpl = require("../templates/cards");
const cardModel = require("./card/model");
const designs = require("./card/designs");
const raster = require("./card/raster");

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

/** Read a raw request body, capped. Used for image uploads. */
function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error("body too large"), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

/** Read a JSON body, capped. */
async function readJson(req, maxBytes = 256 * 1024) {
  const buf = await readBody(req, maxBytes);
  if (!buf.length) return null;
  try {
    return JSON.parse(buf.toString("utf8"));
  } catch {
    throw Object.assign(new Error("invalid JSON"), { statusCode: 400 });
  }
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
    body: shop.product({
      product: p, related, currency: ctx.currency, content: site,
      cardTemplate: p.kind === "card" ? q.cardTemplateForProduct(p.slug) : null,
    }),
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

  // A card may arrive with a design. Accept it only if the token names a draft
  // design for the template this very product sells, so a design cannot be
  // attached to an unrelated line.
  let designId = null;
  const designToken = form.get("design");
  if (designToken) {
    const design = designs.load(designToken);
    const template = q.cardTemplateForProduct(productSlug);
    if (!design || !template || design.template_slug !== template.slug) {
      return redirect(res, `${next}?notice=bad_design`, "/cards");
    }
    designId = design.id;
  }

  const cart = ctx.ensureCart();
  const result = cartStore.addItem(cart.id, variantId, Number(form.get("qty") || 1), designId);
  if (!result.ok) return redirect(res, `${next}?notice=${result.error}`, "/collections");

  return redirect(res, "/cart?notice=added");
}

async function routeCartUpdate(req, res, url, ctx) {
  const form = await readForm(req);
  if (!form || !ctx.cart) return redirect(res, "/cart");

  const lineId = Number(form.get("line"));
  const qty = Number(form.get("qty"));
  if (!Number.isInteger(lineId)) return redirect(res, "/cart");

  const result = cartStore.setQty(ctx.cart.id, lineId, qty);
  if (!result.ok) return redirect(res, `/cart?notice=${result.error}`);

  return redirect(res, `/cart?notice=${qty === 0 ? "removed" : "updated"}`);
}

async function routeSetCurrency(req, res, url, ctx) {
  const form = await readForm(req);
  const to = form?.get("to");
  if (to && money.isSupported(to)) ctx.setCurrency(to);
  return redirect(res, form?.get("next") || "/");
}

/* --- Cards ---------------------------------------------------------------- */

function routeCardsIndex(req, res, url, ctx) {
  sendHtml(res, layout({
    ...shell(ctx, url),
    title: "Personalised cards",
    description: "Design your own card: your words, your photos, previewed exactly as it prints.",
    body: cardsTpl.cardsIndex({
      templates: q.cardTemplates(ctx.currency),
      currency: ctx.currency,
    }),
  }));
}

const DESIGN_COOKIE = "design";

/**
 * "Personalise": remember the size that was chosen on the product page and
 * hand off to the editor. The size travels in the URL rather than in the
 * design document, because the document is validated strictly against the
 * template layout and a variant choice is not part of that layout.
 */
async function routeCardStart(req, res, url, ctx, slug) {
  const template = q.cardTemplate(slug);
  if (!template || !template.product_slug) return redirect(res, "/cards");

  const form = await readForm(req);
  const variant = form && form.get("variant");
  // Validate against the product's own variants; anything else falls through
  // to the editor without a size and the editor asks for one.
  const known = variant && q.variantId(template.product_slug, variant);
  const query = known ? `?size=${encodeURIComponent(variant)}` : "";
  return redirect(res, `/cards/${slug}/design${query}`);
}

/**
 * Open the editor. A design is created on first arrival and its token kept in a
 * cookie, so a customer who closes the tab and comes back still has their work.
 * The token is opaque, so a draft is reachable only by whoever started it.
 */
function routeCardEditor(req, res, url, ctx, slug) {
  const template = q.cardTemplate(slug);
  if (!template || !template.product_slug) return routeNotFound(req, res, url, ctx);

  const product = q.productBySlug(template.product_slug, ctx.currency);
  if (!product) return routeNotFound(req, res, url, ctx);

  // Reuse the cookie's design only if it belongs to this template and is still
  // a draft; otherwise start a fresh one.
  const cookieToken = ctx.cookies[`${DESIGN_COOKIE}_${slug}`];
  let design = designs.load(cookieToken);
  if (!design || design.template_slug !== slug || design.status !== "draft") {
    design = designs.create(template);
    context.setCookie(res, `${DESIGN_COOKIE}_${slug}`, design.token, { httpOnly: true });
  }

  const uploads = designs.uploadsForDesign(design.id).map((u) => ({
    token: u.token, width: u.width, height: u.height,
  }));

  const priced = product.variants.filter((v) => v.amount_minor !== null);
  const requested = url.searchParams.get("size");
  const selected = priced.find((v) => v.slug === requested) || priced[0] || null;

  sendHtml(res, cardsTpl.editor({
    template,
    design: { token: design.token, doc: design.doc, uploads },
    kit: cardModel.kit,
    variants: priced.map((v) => ({
      slug: v.slug,
      label: v.label,
      price: money.format(v.amount_minor, ctx.currency),
      selected: !!selected && v.slug === selected.slug,
    })),
    currency: ctx.currency,
    productSlug: template.product_slug,
  }));
}

/** Load the design named by the cookie for this template, or null. */
function designFor(ctx, slug) {
  const design = designs.load(ctx.cookies[`${DESIGN_COOKIE}_${slug}`]);
  return design && design.template_slug === slug ? design : null;
}

async function routeCardSave(req, res, url, ctx, slug) {
  const template = q.cardTemplate(slug);
  const design = designFor(ctx, slug);
  if (!template || !design) return sendJson(res, { error: "no_design" }, 404);

  const body = await readJson(req);
  try {
    const { doc, warnings } = designs.save(design, template, body && body.doc);
    return sendJson(res, { ok: true, doc, warnings });
  } catch (err) {
    if (err.name === "DesignError") {
      return sendJson(res, { error: "invalid_design", message: err.message, field: err.field }, 422);
    }
    throw err;
  }
}

async function routeCardUpload(req, res, url, ctx, slug) {
  const design = designFor(ctx, slug);
  if (!design) return sendJson(res, { error: "no_design" }, 404);

  const limit = cardModel.kit.upload.max_bytes;
  try {
    const buf = await readBody(req, limit + 1024);
    const result = await designs.addUpload(buf, {
      designId: design.id,
      filename: String(req.headers["x-filename"] || "photo"),
    });
    return sendJson(res, { ok: true, upload: result });
  } catch (err) {
    if (err.name === "UploadError") return sendJson(res, { error: "bad_upload", message: err.message }, 422);
    if (err.statusCode === 413) {
      return sendJson(res, {
        error: "too_large",
        message: `Images must be under ${Math.round(limit / 1024 / 1024)}MB.`,
      }, 413);
    }
    throw err;
  }
}

/** Serve a customer photo by token. Uploads live outside the docroot. */
function routeCardUploadFile(req, res, url, ctx, token) {
  const upload = designs.getUpload(token);
  const full = upload && designs.uploadPath(upload);
  if (!full) return routeNotFound(req, res, url, ctx);

  const stat = fs.statSync(full);
  res.writeHead(200, {
    "Content-Type": upload.mime,
    "Content-Length": stat.size,
    // Content at a token URL never changes, but it is not public either.
    "Cache-Control": "private, max-age=86400",
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": "inline",
  });
  fs.createReadStream(full).pipe(res);
}

/**
 * Render the preview the customer approves. Deliberately the same renderer the
 * print file uses, rather than a picture of the editor's own canvas.
 */
async function routeCardPreview(req, res, url, ctx, slug) {
  const template = q.cardTemplate(slug);
  const design = designFor(ctx, slug);
  if (!template || !design) return sendJson(res, { error: "no_design" }, 404);

  const body = await readJson(req);
  let doc = design.doc;
  if (body && body.doc) {
    try {
      doc = cardModel.normalizeDoc(body.doc, template).doc;
    } catch (err) {
      if (err.name === "DesignError") {
        return sendJson(res, { error: "invalid_design", message: err.message }, 422);
      }
      throw err;
    }
  }

  const png = await raster.toPng(template, doc, {
    uploads: designs.uploadsForDoc(doc),
    target: { width_mm: template.width_mm, height_mm: template.height_mm },
    dpr: 2,
  });
  res.writeHead(200, {
    "Content-Type": "image/png",
    "Content-Length": png.length,
    "Cache-Control": "no-store",
  });
  res.end(png);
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
  { method: "GET",  pattern: /^\/cards$/,                     handler: routeCardsIndex },
  { method: "GET",  pattern: /^\/cards\/([a-z0-9-]+)\/design$/, handler: routeCardEditor },
  { method: "POST", pattern: /^\/cards\/([a-z0-9-]+)\/start$/,  handler: routeCardStart },
  { method: "PUT",  pattern: /^\/api\/cards\/([a-z0-9-]+)\/design$/,  handler: routeCardSave },
  { method: "POST", pattern: /^\/api\/cards\/([a-z0-9-]+)\/upload$/,  handler: routeCardUpload },
  { method: "POST", pattern: /^\/api\/cards\/([a-z0-9-]+)\/preview$/, handler: routeCardPreview },
  { method: "GET",  pattern: /^\/cards\/upload\/([A-Za-z0-9_-]{16,64})$/, handler: routeCardUploadFile },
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
