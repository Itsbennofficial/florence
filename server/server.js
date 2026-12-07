"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const { config } = require("./config");
const { serveStatic } = require("./static");
const { html, toString } = require("./render");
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
const checkout = require("./checkout");
const shipping = require("./shipping");
const orders = require("./orders");
const checkoutTpl = require("../templates/checkout");
const contentTpl = require("../templates/content");
const accountTpl = require("../templates/account");
const workTpl = require("../templates/work");
const searchTpl = require("../templates/search");
const siteSearch = require("./search");
const enquiries = require("./enquiries");
const reviews = require("./reviews");
const newsletter = require("./newsletter");
const geo = require("./geo");
const mailTpl = require("../templates/mail");
const accounts = require("./accounts");
const admin = require("./admin");
const adminTpl = require("../templates/admin");
const paystack = require("./providers/paystack");
const sandbox = require("./providers/sandbox");
const email = require("./providers/email");
const queue = require("./queue");
const jobs = require("./jobs");
const designs = require("./card/designs");
const group = require("./card/group");
const video = require("./card/video");
const raster = require("./card/raster");

const site = JSON.parse(fs.readFileSync(path.join(config.dataDir, "site.json"), "utf8"));
const cardIdeas = JSON.parse(fs.readFileSync(path.join(config.dataDir, "card_messages.json"), "utf8"));
const qrCodes = require("./card/qr");
const hero = JSON.parse(fs.readFileSync(path.join(config.dataDir, "hero.json"), "utf8"));
// The Christmas Edit (tools/import_christmas.py) and the priced catalogue
// (tools/import_catalogue.py). Both are generated files read once at boot.
const christmasData = JSON.parse(fs.readFileSync(path.join(config.dataDir, "christmas.json"), "utf8"));
const catalogueData = JSON.parse(fs.readFileSync(path.join(config.dataDir, "catalogue.json"), "utf8"));
const catalogueByRef = new Map(catalogueData.items.map((i) => [i.ref, i]));
const christmasTpl = require("../templates/christmas");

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
// Off-site redirects are refused unless the host is one we hand customers to
// on purpose. A customer-supplied "next" can never point anywhere else.
const REDIRECT_HOSTS = new Set(["checkout.paystack.com", "paystack.com"]);

function offsiteAllowed(target) {
  try {
    const u = new URL(target);
    return u.protocol === "https:" && REDIRECT_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

function redirect(res, target, fallback = "/", status = 303) {
  const safe =
    typeof target === "string"
      && ((/^\/(?!\/)/.test(target) && !target.includes("\\")) || offsiteAllowed(target))
      ? target
      : fallback;
  res.writeHead(status, { Location: safe, "Cache-Control": "no-store" });
  res.end();
}

/* --- Request bodies ------------------------------------------------------- */

const MAX_BODY_BYTES = 16 * 1024;

/**
 * Read a urlencoded form body, capped so a large POST cannot exhaust memory.
 *
 * The cap is a parameter because the admin's price grid is a legitimately
 * large form — one field per variant per currency — and a catalogue of any
 * size would exceed a limit set for a checkout form. Shop forms keep the
 * default.
 */
function readForm(req, maxBytes = MAX_BODY_BYTES) {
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
      if (size > maxBytes) {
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
/**
 * The Cards entry in the primary nav is built from the card taxonomy rather
 * than written into site.json, so a new occasion appears in the menu the
 * moment it has a design. Only categories that hold a live design are shown:
 * a menu link to an empty page is worse than no link.
 */
function cardsNavColumns() {
  const cats = q.cardCategories();
  const live = (kind) => (cats[kind] || []).filter((c) => c.count > 0)
    .map((c) => ({ label: c.title, href: `/cards/${c.slug}` }));
  const pick = (kind, slugs) => slugs
    .map((slug) => (cats[kind] || []).find((c) => c.slug === slug && c.count > 0))
    .filter(Boolean)
    .map((c) => ({ label: c.title, href: `/cards/${c.slug}` }));
  const columns = [];
  const occasions = live("occasion");
  if (occasions.length) columns.push({ title: "Occasions", href: "/cards", items: occasions, wide: true });
  const formats = live("format");
  if (formats.length) columns.push({ title: "Formats", items: formats });
  const create = pick("trait", ["blank-canvas", "photo-upload", "group-cards", "video-cards"]);
  if (create.length) columns.push({ title: "Create Your Own", items: create });
  const popular = pick("trait", ["most-popular", "new-designs", "funny"]);
  if (popular.length) columns.push({ title: "Browse", items: popular });
  return columns;
}

function navFor() {
  return site.nav.map((item) => {
    if (item.href !== "/cards") return item;
    // The desktop menu opens the whole taxonomy in columns; the phone drawer
    // keeps to the two links site.json names, since forty rows in a drawer
    // is a list nobody scrolls.
    return {
      ...item,
      columns: [
        ...(item.children ? [{ title: "Cards", items: item.children }] : []),
        ...cardsNavColumns(),
      ],
      promo: {
        href: "/cards/blank-canvas",
        kicker: "Free to design",
        title: "Make one from scratch",
        text: "Your words, your photos, your stickers. Pay only if you want it printed.",
        cta: "Start designing",
      },
    };
  });
}

// Pages that are personal, transactional or endless (search) stay out of
// Google; everything else gets a canonical so ?query variants fold into one URL.
const PRIVATE_PATH = /^\/(cart|checkout|account|order|search|admin|newsletter|v\/|cards\/(sign|upload|video)\/|cards\/[a-z0-9-]+\/design)/;

function shell(ctx, url, extra = {}) {
  const pathname = url.pathname.replace(/(.)\/$/, "$1");
  const noindex = PRIVATE_PATH.test(pathname);
  return {
    canonical: noindex ? undefined : config.siteOrigin + pathname,
    noindex,
    nav: navFor(),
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

/**
 * Shilling prices from the client's lists, shown in the visitor's currency
 * with the same rounding the seeded product prices get.
 */
function pricing(currency) {
  const rate = (fx.rates()[currency] || {}).rate;
  const minorOf = (kes) => (kes ? money.convertAndRound(kes, currency, rate) ?? 0 : 0);
  return { minorOf, priceOf: (kes) => money.format(minorOf(kes), currency) };
}

/* --- Routes --------------------------------------------------------------- */

/** Tells Google the brand's names, so "7lorence" and "Florence" both resolve to this site. */
function homeStructuredData() {
  const origin = config.siteOrigin;
  const b = config.brand;
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        "@id": `${origin}/#website`,
        url: `${origin}/`,
        name: b.handle,
        alternateName: [b.name, `${b.name} Flowers`, `${b.name} Nairobi`, "7lorence.com"],
        publisher: { "@id": `${origin}/#business` },
        potentialAction: {
          "@type": "SearchAction",
          target: { "@type": "EntryPoint", urlTemplate: `${origin}/search?q={search_term_string}` },
          "query-input": "required name=search_term_string",
        },
      },
      {
        "@type": "Florist",
        "@id": `${origin}/#business`,
        name: b.name,
        alternateName: [b.handle, b.legalName, `${b.name} Nairobi`],
        url: `${origin}/`,
        logo: `${origin}/img/brand/apple-touch-icon.png`,
        image: `${origin}/img/brand/og.png`,
        description: b.tagline,
        slogan: b.strapline,
        email: b.email,
        telephone: b.whatsappNumber.replace(/\s+/g, ""),
        address: { "@type": "PostalAddress", addressLocality: "Nairobi", addressCountry: "KE" },
        areaServed: { "@type": "City", name: "Nairobi" },
        currenciesAccepted: "KES, USD",
        sameAs: [b.instagram, b.tiktok, b.x],
      },
    ],
  };
}

function routeHome(req, res, url, ctx) {
  const featured = q.productsByCollection(site.home.featured.collection, ctx.currency, 12);
  sendHtml(res, layout({
    ...shell(ctx, url),
    title: null,
    description: "Florence (7lorence) is a Nairobi florist: fresh bouquets, cakes, personalised cards " +
      "and event flowers, with same-day delivery across Nairobi. Order online or on WhatsApp.",
    structuredData: homeStructuredData(),
    overHero: true,
    body: home({
      content: site,
      featured,
      seasonal: site.home.hero.season === "christmas" ? christmasProducts(ctx.currency) : [],
      mustHaves: q.productsBySlugs(site.home.must_haves.products, ctx.currency),
      gallery: q.media("gallery", 30),
      clips: q.videosByFile(),
      hero,
      currency: ctx.currency,
      // The named jobs, for the case carousel.
      cases: q.workCategories("case"),
      reviews: reviews.approved(6),
      reviewSummary: reviews.summary(),
      reviewNotice: url.searchParams.get("notice") === "review_thanks",
      reviewer: reviewer(ctx),
    }),
  }));
}

/* --- Reviews -------------------------------------------------------------- */

const EMPTY_REVIEW = { name: "", location: "", ordered: "", rating: 0, body: "", email: "", order: "" };

function reviewValues(form) {
  const clean = (k, max) => String(form.get(k) || "")
    .replace(/[^\P{C}\n]/gu, " ").trim().slice(0, max);
  return {
    name: clean("name", reviews.NAME_MAX),
    location: clean("location", reviews.LOCATION_MAX),
    ordered: clean("ordered", reviews.ORDERED_MAX),
    rating: Number(form.get("rating")) || 0,
    body: clean("body", reviews.BODY_MAX),
    email: clean("email", 320),
    order: clean("order", 20).toUpperCase(),
  };
}

/** Who may review right now: a signed-in account with a paid order needs no order number. */
function reviewer(ctx) {
  const acc = currentAccount(ctx);
  if (!acc) return { account: null, canReviewFreely: false };
  return { account: acc, canReviewFreely: Boolean(reviews.orderFor({ accountId: acc.id })) };
}

function renderReviews(res, url, ctx, extra = {}) {
  const who = reviewer(ctx);
  sendHtml(res, layout({
    ...shell(ctx, url),
    title: "Reviews",
    description: "What people say about Florence and where to say it.",
    body: contentTpl.reviewsPage({
      reviews: reviews.approved(60),
      summary: reviews.summary(),
      values: { ...EMPTY_REVIEW, email: who.account ? who.account.email : "" },
      errors: {}, sent: false,
      signedIn: who.canReviewFreely,
      ...extra,
    }),
  }));
}

function routeReviews(req, res, url, ctx) {
  renderReviews(res, url, ctx);
}

async function routeReviewSubmit(req, res, url, ctx) {
  const form = await readForm(req);
  if (!form) return redirect(res, "/reviews");
  const values = reviewValues(form);
  const who = reviewer(ctx);
  const errors = reviews.validate(values, { signedIn: who.canReviewFreely });
  // Bots fill the hidden field; they get the thank-you and nothing is stored.
  const trapped = String(form.get("company") || "").length > 0;

  // The purchase check. Only customers with a paid order may review and
  // each order is reviewed once.
  let order = null;
  if (!Object.keys(errors).length && !trapped) {
    order = reviews.orderFor({
      accountId: who.account ? who.account.id : null,
      email: values.email, orderRef: values.order,
    });
    if (!order) {
      errors.order = who.account
        ? "We couldn't find a paid order under this account or that number and email."
        : "We couldn't match that order number to that email. Check your confirmation email.";
    } else if (reviews.alreadyReviewed(order.id)) {
      errors.order = `Order ${order.public_id} already has a review. Thank you!`;
    }
  }
  if (Object.keys(errors).length && !trapped) {
    return renderReviews(res, url, ctx, { values, errors });
  }
  if (!trapped) {
    const saved = reviews.create(values, order.id);
    jobs.sendMail({
      to: config.brand.email,
      subject: `New review from ${values.name} (${values.rating}/5)`,
      text: [
        `${values.name}${values.location ? `, ${values.location}` : ""} left a ${values.rating}-star review.`,
        `Order: ${order.public_id}`,
        values.ordered ? `Ordered: ${values.ordered}` : "",
        "",
        values.body,
        "",
        `It is waiting for approval at ${config.siteOrigin}/admin/reviews.`,
      ].filter(Boolean).join("\n"),
      key: `review:${saved.id}`,
    });
  }
  const back = String(form.get("back") || "") === "home" ? "/?notice=review_thanks#reviews" : null;
  if (back) return redirect(res, back);
  return renderReviews(res, url, ctx, { sent: true });
}

/* --- Newsletter ----------------------------------------------------------- */

function renderNewsletter(res, url, ctx, state, extra = {}, status = 200) {
  const [title] = contentTpl.NEWSLETTER_STATES[state] || ["UNSUBSCRIBE"];
  sendHtml(res, layout({
    ...shell(ctx, url),
    title: title.charAt(0) + title.slice(1).toLowerCase(),
    noindex: true,
    body: contentTpl.newsletterResult({ state, ...extra }),
  }), status);
}

function newsletterUnsubscribeUrl(subscriber) {
  return `${jobs.siteOrigin()}/newsletter/unsubscribe/${subscriber.token}`;
}

/**
 * Both sign-up forms post here: the band on the home page and the footer on
 * every page. A plain form post gets a page back; main.js posts with
 * Accept: application/json and shows the answer in place instead.
 */
async function routeNewsletterSubscribe(req, res, url, ctx) {
  const form = await readForm(req);
  if (!form) return redirect(res, "/");
  const wantsJson = String(req.headers.accept || "").includes("application/json");
  const answer = (state, extra = {}, status = 200) => (wantsJson
    ? sendJson(res, { ok: status < 400, state,
                      message: contentTpl.NEWSLETTER_STATES[state][1] }, status)
    : renderNewsletter(res, url, ctx, state, extra, status));

  const email = newsletter.normalise(form.get("email"));
  // Bots fill the hidden field. They get the thank-you and nothing happens.
  if (String(form.get("company") || "").length > 0) return answer("thanks");
  if (!newsletter.valid(email)) return answer("invalid", { email }, 400);

  const prefix = geo.prefixOf(geo.clientIp(req)) || "unknown";
  if (newsletter.limited(prefix)) return answer("limited", {}, 429);
  newsletter.recordAttempt(prefix);

  const { outcome, subscriber } = newsletter.subscribe(email, String(form.get("source") || ""));
  if (outcome !== "already") {
    const unsubscribeUrl = newsletterUnsubscribeUrl(subscriber);
    const msg = mailTpl.newsletterWelcome({ shopUrl: `${jobs.siteOrigin()}/collections`, unsubscribeUrl });
    jobs.sendMail({
      to: subscriber.email,
      ...msg,
      // One-click unsubscribe (RFC 8058): Gmail and Yahoo show their own
      // unsubscribe button from these and expect them on list mail.
      headers: {
        "List-Unsubscribe": `<${unsubscribeUrl}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
      key: `newsletter-welcome:${subscriber.id}:${subscriber.signups}`,
    });
    console.log(`[newsletter] ${outcome === "new" ? "new subscriber" : "resubscribed"} #${subscriber.id} (${subscriber.source || "unknown form"})`);
  }
  return answer(outcome === "already" ? "already" : "thanks");
}

function routeNewsletterUnsubscribePage(req, res, url, ctx, token) {
  const sub = newsletter.byToken(token);
  if (!sub) return renderNewsletter(res, url, ctx, "unknown", {}, 404);
  if (sub.status !== "subscribed") return renderNewsletter(res, url, ctx, "unsubscribed", { email: sub.email });
  return renderNewsletter(res, url, ctx, "confirm", { email: sub.email, token: sub.token });
}

/** The confirm button, and the one-click POST mail clients send for us. */
async function routeNewsletterUnsubscribe(req, res, url, ctx, token) {
  await readForm(req).catch(() => null);
  const sub = newsletter.byToken(token);
  if (!sub) return renderNewsletter(res, url, ctx, "unknown", {}, 404);
  if (newsletter.unsubscribe(token)) console.log(`[newsletter] unsubscribed #${sub.id}`);
  return renderNewsletter(res, url, ctx, "unsubscribed", { email: sub.email });
}

/* --- Catalogue ------------------------------------------------------------ */

/** Every design on the price list, with its price. */
function routeCatalogue(req, res, url, ctx) {
  sendHtml(res, layout({
    ...shell(ctx, url),
    title: "Catalogue & prices",
    description: `${catalogueData.items.length} Florence bouquets with their prices, from ` +
      `${money.format(pricing(ctx.currency).minorOf(1000), ctx.currency)}. Pick a design and we'll make it for you in Nairobi.`,
    body: contentTpl.catalogue({
      catalogue: catalogueData,
      products: q.allProducts(ctx.currency, 60).filter((p) => p.kind === "physical" && !p.slug.startsWith("christmas-")),
      currency: ctx.currency,
      priceOf: pricing(ctx.currency).priceOf,
    }),
  }));
}

/* --- Christmas ------------------------------------------------------------- */

/** The collection's products, with the shilling price and unit from the JSON. */
function christmasProducts(currency) {
  const bySlug = new Map(christmasData.products.map((p) => [p.slug, p]));
  return q.productsByCollection("christmas", currency, 20)
    .filter((p) => bySlug.has(p.slug))
    .map((p) => ({ ...p, kes: bySlug.get(p.slug).kes, variant: bySlug.get(p.slug).variant }));
}

function routeChristmas(req, res, url, ctx) {
  const { priceOf, minorOf } = pricing(ctx.currency);
  sendHtml(res, layout({
    ...shell(ctx, url),
    title: "The Christmas Edit",
    description: "Christmas decor from Florence: velvet bows, bauble garlands, floating gift boxes, " +
      "trees and lights, bought by the piece or installed for you in Nairobi.",
    overHero: true,
    body: christmasTpl.christmas({
      page: christmasData.page,
      products: christmasProducts(ctx.currency),
      currency: ctx.currency,
      priceOf,
      minorOf,
    }),
  }));
}

// Collections that are not flowers. Everything else counts as flowers, so a
// new flower collection appears on Shop all without touching this.
const NOT_FLOWERS = new Set(["christmas", "cakes", "cards", "date-night-stays"]);

function routeCollectionsIndex(req, res, url, ctx) {
  const all = q.collectionsWithCovers(ctx.currency);
  const flowerGroups = all
    .filter((c) => !NOT_FLOWERS.has(c.slug))
    .map((c) => ({ ...c, products: q.productsByCollection(c.slug, ctx.currency, 200) }))
    .filter((g) => g.products.length);
  sendHtml(res, layout({
    ...shell(ctx, url),
    title: "Shop all",
    description: "Every Florence flower arrangement with its price, plus cakes, cards and styled stays.",
    body: shop.collectionsIndex({
      flowerGroups,
      others: all.filter((c) => NOT_FLOWERS.has(c.slug)),
      currency: ctx.currency,
    }),
  }));
}

/** Shop collection -> the bespoke work behind it. */
const COLLECTION_WORK = {
  cakes: "wedding-cakes",
  seasonal: "weddings",
  "gallery-edit": "partnerships",
};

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
      // A collection that has a made-to-order counterpart points at it, so
      // browsing cakes is not a dead end for someone planning a wedding.
      related: COLLECTION_WORK[slug]
        ? q.workCategories("service").find((w) => w.slug === COLLECTION_WORK[slug]) || null
        : null,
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
  const templates = q.cardTemplates(ctx.currency);
  const categories = q.cardCategories();
  // Group once in memory rather than one query per rail: 49 templates and a
  // handful of categories is nothing and it keeps the hub to two queries.
  const links = q.cardTemplateCategoryLinks();
  const bySlug = new Map(templates.map((t) => [t.slug, t]));
  const byCategory = {};
  for (const l of links) {
    const t = bySlug.get(l.template_slug);
    if (t) (byCategory[l.category_slug] ||= []).push(t);
  }
  sendHtml(res, layout({
    ...shell(ctx, url),
    title: "Personalised cards — free to design",
    description: "Design your own card for free: your words, your photos, previewed exactly as it prints. Pay only if you want it printed and posted.",
    body: cardsTpl.cardsIndex({ templates, currency: ctx.currency, categories, byCategory }),
  }));
}

function routeCardCategory(req, res, url, ctx, slug) {
  const category = q.cardCategory(slug);
  if (!category) return routeNotFound(req, res, url, ctx);
  sendHtml(res, layout({
    ...shell(ctx, url),
    title: `${category.title} cards — free to design`,
    description: category.blurb
      ? `${category.title} cards. ${category.blurb} Free to design; pay only if you want it printed and posted.`
      : `${category.title} cards, free to design.`,
    body: cardsTpl.cardCategoryPage({
      category,
      templates: q.cardTemplates(ctx.currency, { category: slug }),
      currency: ctx.currency,
      categories: q.cardCategories(),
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
  // Resolved once without choices to check the template exists and to create a
  // design; re-resolved below against whatever layouts that design holds.
  let template = q.cardTemplate(slug);
  if (!template || !template.product_slug) return routeNotFound(req, res, url, ctx);

  const product = q.productBySlug(template.product_slug, ctx.currency);
  if (!product) return routeNotFound(req, res, url, ctx);

  // "Send again" from the account page: start a fresh draft from a design that
  // was already ordered. Possession of the token is not enough — it is printed
  // on that page and could be passed on — so the design must belong to an
  // order of the signed-in account.
  const reorder = url.searchParams.get("from");
  let design = null;
  if (reorder) {
    const acc = currentAccount(ctx);
    const source = acc
      ? accounts.designsFor(acc.id, 200).find((d) => d.token === reorder)
      : null;
    if (source) {
      design = designs.copyFrom(designs.load(reorder), template);
      context.setCookie(res, `${DESIGN_COOKIE}_${slug}`, design.token, { httpOnly: true });
    }
  }

  // Otherwise reuse the cookie's design if it belongs to this template and is
  // still a draft; failing that, start a fresh one.
  if (!design) {
    const cookieToken = ctx.cookies[`${DESIGN_COOKIE}_${slug}`];
    design = designs.load(cookieToken);
    if (!design || design.template_slug !== slug || design.status !== "draft") {
      design = designs.create(template);
      context.setCookie(res, `${DESIGN_COOKIE}_${slug}`, design.token, { httpOnly: true });
    }
  }

  // Re-resolve so the zones handed to the editor are the ones this design's own
  // items point at.
  template = q.cardTemplate(slug, cardModel.layoutChoices(design.doc)) || template;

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
    ideas: cardIdeas.groups,
    groupable: group.supports(template),
    video: videoState(video.forDesign(design.id)),
    videoLimits: video.LIMITS,
  }));
}

/** Load the design named by the cookie for this template or null. */
function designFor(ctx, slug) {
  const design = designs.load(ctx.cookies[`${DESIGN_COOKIE}_${slug}`]);
  return design && design.template_slug === slug ? design : null;
}

async function routeCardSave(req, res, url, ctx, slug) {
  const design = designFor(ctx, slug);
  if (!design) return sendJson(res, { error: "no_design" }, 404);

  const body = await readJson(req);
  // The template has to be resolved with the layouts the *submitted* document
  // asks for, before its items are validated: items reference zones by id, and
  // two layouts are two different sets of ids. Resolving against the old
  // choices would reject every item in a newly chosen layout.
  const template = q.cardTemplate(slug, cardModel.layoutChoices(body && body.doc));
  if (!template) return sendJson(res, { error: "no_design" }, 404);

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

/* --- Video message cards -------------------------------------------------- */

function videoState(row) {
  if (!row) return null;
  return {
    token: row.token,
    status: row.status,
    error: row.error || "",
    filename: row.filename,
    duration_s: row.duration_s,
    qr: video.renderInfo(row).qr,
    url: video.publicUrl(row.token),
    poster: row.status === "ready" ? `/cards/video/${row.token}/poster.jpg` : null,
    src: row.status === "ready" ? `/cards/video/${row.token}/video.mp4` : null,
  };
}

/** Stream a request body to a file, capped. Videos are too big to buffer. */
function readBodyToFile(req, file, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const out = fs.createWriteStream(file);
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error("body too large"), { statusCode: 413 }));
        req.destroy();
        out.destroy();
        return;
      }
      if (!out.write(chunk)) { req.pause(); out.once("drain", () => req.resume()); }
    });
    req.on("end", () => out.end(() => resolve(size)));
    req.on("error", reject);
    out.on("error", reject);
  });
}

function routeCardVideoGet(req, res, url, ctx, slug) {
  const design = designFor(ctx, slug);
  if (!design) return sendJson(res, { error: "no_design" }, 404);
  return sendJson(res, { video: videoState(video.forDesign(design.id)) });
}

async function routeCardVideoPost(req, res, url, ctx, slug) {
  const design = designFor(ctx, slug);
  if (!design) return sendJson(res, { error: "no_design" }, 404);
  if (design.status !== "draft") return sendJson(res, { error: "submitted" }, 409);

  fs.mkdirSync(video.DIR, { recursive: true });
  const tmp = path.join(video.DIR, `.up-${crypto.randomBytes(8).toString("hex")}`);
  try {
    await readBodyToFile(req, tmp, video.LIMITS.max_bytes + 1024);
    const row = await video.accept(tmp, {
      designId: design.id,
      filename: String(req.headers["x-filename"] || "video"),
      enqueue: (kind, payload, opts) => queue.enqueue(kind, payload, opts),
    });
    // Start on it now rather than at the worker's next tick.
    queue.drain(1).catch(() => {});
    return sendJson(res, { ok: true, video: videoState(row) });
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    if (err.name === "VideoError") return sendJson(res, { error: "bad_video", message: err.message }, 422);
    if (err.statusCode === 413) {
      return sendJson(res, { error: "too_large",
        message: `Videos must be under ${video.LIMITS.max_bytes / 1024 / 1024}MB.` }, 413);
    }
    throw err;
  }
}

function routeCardVideoDelete(req, res, url, ctx, slug) {
  const design = designFor(ctx, slug);
  if (!design) return sendJson(res, { error: "no_design" }, 404);
  const row = video.forDesign(design.id);
  if (row) video.remove(row);
  return sendJson(res, { ok: true, video: null });
}

/** The clip and its poster, by token, with Range so the player can seek. */
function routeCardVideoFile(req, res, url, ctx, token, kind) {
  const row = video.byToken(token);
  if (!row || row.status !== "ready") return routeNotFound(req, res, url, ctx);
  const full = video.filePath(row, kind === "poster.jpg" ? "poster" : "mp4");
  if (!fs.existsSync(full)) return routeNotFound(req, res, url, ctx);
  const stat = fs.statSync(full);
  const type = kind === "poster.jpg" ? "image/jpeg" : "video/mp4";
  const base = {
    "Content-Type": type,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=86400",
    "X-Content-Type-Options": "nosniff",
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ""));
  if (range && type === "video/mp4") {
    let start = range[1] ? Number(range[1]) : 0;
    let end = range[2] ? Number(range[2]) : stat.size - 1;
    if (!range[1] && range[2]) { start = Math.max(0, stat.size - Number(range[2])); end = stat.size - 1; }
    if (start >= stat.size || end >= stat.size || start > end) {
      res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
      return res.end();
    }
    res.writeHead(206, { ...base, "Content-Length": end - start + 1,
                         "Content-Range": `bytes ${start}-${end}/${stat.size}` });
    return fs.createReadStream(full, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...base, "Content-Length": stat.size });
  if (req.method === "HEAD") return res.end();
  fs.createReadStream(full).pipe(res);
}

/** The public playback page the printed QR points at. */
function routeVideoPage(req, res, url, ctx, token) {
  const row = video.byToken(token);
  if (!row) return routeNotFound(req, res, url, ctx);
  video.countView(row);
  return sendHtml(res, layout({
    ...shell(ctx, url),
    title: "A video message for you",
    description: "Someone sent you a card with a video message inside.",
    body: cardsTpl.videoPage({ video: videoState(row) }),
  }));
}

/* --- Group cards ---------------------------------------------------------- */

function groupState(design, template) {
  const shared = design.share_token;
  return {
    supported: group.supports(template),
    open: Boolean(design.signing_open),
    share_url: shared ? `${config.siteOrigin}/cards/sign/${shared}` : null,
    page: group.signingPage(template)?.slug || null,
    max: group.MAX_SIGNATURES,
    signatures: group.signatures(design.id),
  };
}

function routeCardGroupGet(req, res, url, ctx, slug) {
  const design = designFor(ctx, slug);
  if (!design) return sendJson(res, { error: "no_design" }, 404);
  const template = q.cardTemplate(slug, cardModel.layoutChoices(design.doc));
  if (!template) return sendJson(res, { error: "no_design" }, 404);
  return sendJson(res, groupState(design, template));
}

/**
 * The owner's controls: open or close signing, drop a signature and lay the
 * signatures onto the card. Only the design cookie's holder gets here; the
 * signing link never does.
 */
async function routeCardGroupPost(req, res, url, ctx, slug) {
  let design = designFor(ctx, slug);
  if (!design) return sendJson(res, { error: "no_design" }, 404);
  const template = q.cardTemplate(slug, cardModel.layoutChoices(design.doc));
  if (!template) return sendJson(res, { error: "no_design" }, 404);
  if (!group.supports(template)) return sendJson(res, { error: "unsupported" }, 400);

  const body = (await readJson(req)) || {};
  try {
    let placed = null;
    if (body.action === "open") design = group.openSigning(design);
    else if (body.action === "close") design = group.closeSigning(design);
    else if (body.action === "remove") group.removeSignature(design, body.id);
    else if (body.action === "place") placed = group.place(design, template);
    else return sendJson(res, { error: "bad_action" }, 400);
    return sendJson(res, { ok: true, ...groupState(design, template),
                           doc: placed ? placed.doc : undefined,
                           warnings: placed ? placed.warnings : undefined });
  } catch (err) {
    if (err.name === "DesignError") {
      return sendJson(res, { error: "invalid_design", message: err.message }, 422);
    }
    throw err;
  }
}

/** The public signing page. Anyone with the link; nothing but a name and a message. */
function signingView(res, ctx, url, shared, { error = null, values = {}, done = null } = {}) {
  const product = shared.product_slug ? q.productBySlug(shared.product_slug, ctx.currency) : null;
  return sendHtml(res, layout({
    ...shell(ctx, url),
    title: `Sign the card — ${shared.template_title}`,
    description: "Add your name and a message to a group card.",
    noindex: true,
    body: cardsTpl.signPage({
      shared,
      image: product && product.images[0] ? product.images[0] : null,
      names: group.signatures(shared.id).map((s) => s.name),
      max: group.MAX_SIGNATURES,
      nameMax: group.NAME_MAX,
      messageMax: group.MESSAGE_MAX,
      error, values, done,
    }),
  }), error ? 422 : 200);
}

function routeCardSign(req, res, url, ctx, token) {
  const shared = group.byShareToken(token);
  if (!shared) return routeNotFound(req, res, url, ctx);
  const done = url.searchParams.get("signed") ? { name: url.searchParams.get("signed") } : null;
  return signingView(res, ctx, url, shared, { done });
}

async function routeCardSignPost(req, res, url, ctx, token) {
  const shared = group.byShareToken(token);
  if (!shared) return routeNotFound(req, res, url, ctx);
  const form = await readForm(req);
  const values = { name: form?.get("name") || "", message: form?.get("message") || "" };
  try {
    const added = group.sign(shared, values);
    return redirect(res, `/cards/sign/${token}?signed=${encodeURIComponent(added.name)}`);
  } catch (err) {
    if (err.name === "SignError") return signingView(res, ctx, url, shared, { error: err, values });
    throw err;
  }
}

/**
 * Render the preview the customer approves. Deliberately the same renderer the
 * print file uses, rather than a picture of the editor's own canvas.
 */
async function routeCardPreview(req, res, url, ctx, slug) {
  const design = designFor(ctx, slug);
  if (!design) return sendJson(res, { error: "no_design" }, 404);

  const body = await readJson(req);
  // Resolved against whichever document is about to be rendered — the one just
  // posted or the stored one.
  const source = (body && body.doc) || design.doc;
  const template = q.cardTemplate(slug, cardModel.layoutChoices(source));
  if (!template) return sendJson(res, { error: "no_design" }, 404);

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
    video: video.renderInfo(video.forDesign(design.id)),
  });
  res.writeHead(200, {
    "Content-Type": "image/png",
    "Content-Length": png.length,
    "Cache-Control": "no-store",
  });
  res.end(png);
}

/* --- Checkout, orders and payment ----------------------------------------- */

/**
 * The payment provider in force.
 *
 * Paystack the moment well-formed keys are present, the sandbox until then.
 * Chosen per request rather than once at boot so adding the keys and
 * restarting is the whole deployment step and so the admin can see the reason
 * a live provider was refused.
 */
function paymentProvider() {
  const cfg = paystack.readConfig();
  if (cfg.configured) return { impl: paystack, mode: cfg.mode, reason: null };
  return { impl: sandbox, mode: "sandbox", reason: cfg.reason };
}

/** The zone and destination chosen so far, whether typed or already saved. */
function choicesFrom(form) {
  return {
    zone: form?.get("delivery_zone") || null,
    postCountry: form?.get("post_country") || null,
  };
}

const EMPTY_VALUES = { customer: { name: "", email: "", phone: "" }, fulfilment: {} };

function renderCheckout(res, url, ctx, { quote, values, errors, problem }) {
  sendHtml(res, layout({
    ...shell(ctx, url),
    title: "Checkout",
    description: "Complete your Florence order.",
    body: checkoutTpl.checkout({
      quote,
      currency: ctx.currency,
      values,
      errors,
      destinations: shipping.destinations(),
      provider: paymentProvider(),
      problem,
      signedIn: Boolean(currentAccount(ctx)),
    }),
  }));
}

/**
 * Start the form off with what we already know.
 *
 * A signed-in customer gets their name and email and the most recent address
 * they saved for each group. Most recent rather than a chooser: this is a
 * starting point they can type over and a list of radio buttons above every
 * address block would cost more attention than it saves.
 */
function prefillFor(ctx, quote) {
  const acc = currentAccount(ctx);
  if (!acc) return EMPTY_VALUES;

  const values = {
    customer: { name: acc.name || "", email: acc.email, phone: "" },
    fulfilment: {},
  };
  for (const g of quote.groups) {
    const saved = accounts.addressesFor(acc.id, g.kind);
    if (saved.length) values.fulfilment[g.kind] = { ...saved[saved.length - 1].data };
  }
  return values;
}

/**
 * Save the addresses the customer ticked. Runs after the order is written, so
 * a failure here cannot cost them the order — it is a convenience and it
 * reports rather than throws.
 */
function saveTickedAddresses(ctx, checked) {
  const acc = currentAccount(ctx);
  if (!acc) return;
  try {
    for (const [kind, block] of Object.entries(checked.values.fulfilment)) {
      if (!block.save) continue;
      const { save, ...data } = block;
      accounts.saveAddress(acc.id, {
        kind,
        label: kind === "delivery"
          ? [data.recipient_name, data.area].filter(Boolean).join(" — ")
          : [data.recipient_name, data.city].filter(Boolean).join(" — "),
        data,
      });
    }
  } catch (err) {
    console.error(`[account] saving an address failed: ${err.message}`);
  }
}

function routeCheckout(req, res, url, ctx) {
  const summary = cartStore.summary(ctx.cart?.id, ctx.currency);
  if (!summary.lines.length) return redirect(res, "/cart");

  const quote = checkout.quote(summary, ctx.currency, {});
  renderCheckout(res, url, ctx, {
    quote, values: prefillFor(ctx, quote), errors: {}, problem: null,
  });
}

/**
 * Two intents arrive at this one endpoint. "quote" re-prices the basket with
 * the zone or country just chosen and renders the form again — that is what
 * makes the shipping total update without JavaScript and the enhancement
 * simply submits it on change. "pay" is the real submission.
 */
async function routeCheckoutSubmit(req, res, url, ctx) {
  const form = await readForm(req);
  if (!form || !ctx.cart) return redirect(res, "/cart");

  const summary = cartStore.summary(ctx.cart.id, ctx.currency);
  if (!summary.lines.length) return redirect(res, "/cart");

  const quote = checkout.quote(summary, ctx.currency, choicesFrom(form));
  const checked = checkout.validate(form, quote);

  if (form.get("intent") !== "pay") {
    return renderCheckout(res, url, ctx, {
      quote, values: checked.values, errors: {}, problem: null,
    });
  }

  if (!checked.ok || !quote.payable) {
    return renderCheckout(res, url, ctx, {
      quote,
      values: checked.values,
      errors: checked.errors,
      problem: quote.payable ? null : quoteProblem(quote, ctx.currency),
    });
  }

  const acc = currentAccount(ctx);
  const order = orders.createFromCart({
    cart: ctx.cart, summary, quote, values: checked.values, accountId: acc?.id || null,
  });
  saveTickedAddresses(ctx, checked);

  return startPayment(req, res, url, ctx, orders.load(order.id));
}

function quoteProblem(quote, currency) {
  if (quote.problems.includes("unpriceable")) {
    return `Something in your cart isn't priced in ${currency}. Switch currency or remove it.`;
  }
  // Name the group that is holding things up. "Choose a destination" is no
  // help when what is missing is a Nairobi delivery zone and a rate we cannot
  // convert is a different problem again from one that has not been picked.
  const stuck = quote.groups.filter((g) => g.charged && g.fee === null);
  const unpriced = stuck.filter((g) => g.choice);
  if (unpriced.length) {
    return unpriced
      .map((g) => `We can't price the ${g.label.toLowerCase()} in ${currency} right now.`)
      .join(" ") + " Switch currency and we'll try again.";
  }
  if (stuck.length) {
    // Phrased per group rather than as one list, so the verb agrees however
    // many groups are waiting.
    return stuck
      .map((g) => `Tell us where the ${g.label.toLowerCase()} is going.`)
      .join(" ") + " Then we can price your order.";
  }
  return "We couldn't price this order. Please try again.";
}

/**
 * Everything that follows a payment landing.
 *
 * Called from all three settlement paths — the sandbox, the webhook and the
 * return-URL reconciliation — because any of them can be the one that gets
 * there first. `already` is what keeps it to once: a replayed webhook settles
 * the same payment again and gets `already: true`, so no second receipt goes
 * out.
 */
function afterSettle(result) {
  if (!result?.ok || result.already) return;
  if (result.order?.payment_state !== "paid") return;
  jobs.onOrderPaid(result.order);
}

/**
 * Hand off to the gateway. The attempt is recorded before the redirect, so a
 * customer who pays and never comes back still has a payment row for the
 * webhook to settle against.
 */
async function startPayment(req, res, url, ctx, order) {
  const provider = paymentProvider();
  const origin = `${req.headers["x-forwarded-proto"] || "http"}://${req.headers.host}`;

  try {
    const started = await provider.impl.initialize({
      order,
      email: order.customer_email,
      callbackUrl: `${origin}/checkout/return`,
    });
    orders.recordAttempt(order, started);
    orders.logEvent({
      orderId: order.id, provider: started.provider, reference: started.reference,
      event: "initialize", status: "pending",
      amount: order.settle_total_minor, currency: order.settle_currency,
    });
    // Paystack pays on our own page, in a popup; the sandbox has its own page.
    if (started.accessCode) {
      return redirect(res, `/checkout/pay?reference=${encodeURIComponent(started.reference)}`);
    }
    return redirect(res, started.redirectUrl, "/cart");
  } catch (err) {
    orders.logEvent({
      orderId: order.id, provider: provider.impl.name, event: "initialize_failed",
      status: "error", payload: err.message,
    });
    // The order exists and the cart is retired, so send the customer to the
    // order itself rather than back to an empty checkout.
    return redirect(res, orderPath(order, "payment_failed"));
  }
}

function orderPath(order, notice) {
  const q = notice ? `?notice=${encodeURIComponent(notice)}` : "";
  return `/order/${order.public_id}/${order.token}${q}`;
}

/* --- Sandbox ------------------------------------------------------------- */

/**
 * The payment page: the order, and Paystack's popup opened over it. The
 * customer never leaves the site. The popup resumes the transaction the
 * server initialised, so the amount and reference are ours, not the page's;
 * and settlement still happens only through verify() or the webhook.
 */
function routeInlinePayment(req, res, url, ctx) {
  const reference = url.searchParams.get("reference") || "";
  const payment = orders.paymentByRef.get(reference);
  if (!payment || payment.provider !== "paystack") return routeNotFound(req, res, url, ctx);
  const order = orders.load(payment.order_id);
  if (order.payment_state === "paid") return redirect(res, orderPath(order));
  let auth = {};
  try { auth = JSON.parse(payment.authorization || "{}"); } catch { /* fall through */ }
  const cfg = paystack.readConfig();

  sendHtml(res, layout({
    ...shell(ctx, url),
    title: "Payment",
    head: html`<script src="https://js.paystack.co/v2/inline.js" defer></script>`,
    body: checkoutTpl.inlinePayment({
      order, reference,
      accessCode: auth.access_code || "",
      hostedUrl: auth.url || "",
      publicKey: cfg.publicKey,
      returnUrl: `/checkout/return?reference=${encodeURIComponent(reference)}`,
      orderUrl: orderPath(order),
      cancelled: url.searchParams.get("notice") === "cancelled",
    }),
  }));
}

function routeSandboxPayment(req, res, url, ctx) {
  const reference = url.searchParams.get("reference") || "";
  const payment = orders.paymentByRef.get(reference);
  if (!payment) return routeNotFound(req, res, url, ctx);
  const order = orders.load(payment.order_id);

  sendHtml(res, layout({
    ...shell(ctx, url),
    title: "Test payment",
    body: checkoutTpl.sandboxPayment({ order, reference }),
  }));
}

/**
 * The sandbox's stand-in for a webhook. It goes through exactly the same
 * `orders.settle` path as Paystack, so what is exercised here is the real
 * settlement logic and not a shortcut around it.
 */
async function routeSandboxSettle(req, res, url, ctx) {
  if (paymentProvider().impl !== sandbox) return redirect(res, "/cart");

  const form = await readForm(req);
  const reference = form?.get("reference") || "";
  const payment = orders.paymentByRef.get(reference);
  if (!payment) return redirect(res, "/cart");

  const paid = form.get("outcome") === "success";
  const result = orders.settle({
    reference,
    paid,
    status: paid ? "success" : "failed",
    amount_minor: payment.amount_minor,
    currency: payment.currency,
  });

  orders.logEvent({
    orderId: payment.order_id, provider: "sandbox", reference,
    event: "sandbox_settle", status: paid ? "success" : "failed",
    amount: payment.amount_minor, currency: payment.currency,
  });
  afterSettle(result);

  const order = result.order || orders.load(payment.order_id);
  return redirect(res, orderPath(order, paid ? "paid" : "payment_failed"));
}

/* --- Gateway callback and webhook ---------------------------------------- */

/**
 * Where the gateway sends the customer back. It is *not* what marks an order
 * paid — the browser can be redirected here by anyone. It reconciles by asking
 * the provider directly, then shows the order.
 */
async function routeCheckoutReturn(req, res, url, ctx) {
  const reference = url.searchParams.get("reference") || url.searchParams.get("trxref") || "";
  const payment = orders.paymentByRef.get(reference);
  if (!payment) return redirect(res, "/cart");

  const order = orders.load(payment.order_id);
  const provider = paymentProvider();

  if (order.payment_state !== "paid" && provider.impl === paystack) {
    try {
      const event = await provider.impl.verify(reference);
      orders.logEvent({
        orderId: order.id, provider: "paystack", reference, event: "verify",
        status: event.status, amount: event.amount_minor, currency: event.currency,
      });
      afterSettle(orders.settle(event));
    } catch (err) {
      orders.logEvent({
        orderId: order.id, provider: "paystack", reference, event: "verify_failed",
        status: "error", payload: err.message,
      });
    }
  }

  return redirect(res, orderPath(orders.load(order.id)));
}

/**
 * The webhook and the only thing that is trusted to move money.
 *
 * The signature is checked against the raw bytes before the body is parsed,
 * and an event that does not verify is logged and answered 401 — never acted
 * on. Paystack retries, so `orders.settle` is idempotent.
 */
async function routePaystackWebhook(req, res) {
  const raw = await readBody(req, 512 * 1024);

  if (!paystack.verifySignature(raw, req.headers["x-paystack-signature"])) {
    orders.logEvent({
      provider: "paystack", event: "webhook_rejected", status: "bad_signature",
      payload: raw.toString("utf8").slice(0, 500),
    });
    return sendJson(res, { error: "bad signature" }, 401);
  }

  let body;
  try {
    body = JSON.parse(raw.toString("utf8"));
  } catch {
    return sendJson(res, { error: "bad json" }, 400);
  }

  const normalized = paystack.normalizeEvent(body.data || {});
  const payment = orders.paymentByRef.get(normalized.reference);

  orders.logEvent({
    orderId: payment?.order_id || null,
    provider: "paystack",
    reference: normalized.reference,
    event: String(body.event || "unknown"),
    status: normalized.status,
    amount: normalized.amount_minor,
    currency: normalized.currency,
    payload: raw.toString("utf8"),
  });

  if (body.event === "charge.success") {
    const result = orders.settle({ ...normalized, paid: true });
    afterSettle(result);
    if (!result.ok) {
      // Answer 200 anyway: a retry will not fix a mismatched amount, and
      // Paystack would keep resending for hours. The event is logged for a
      // human to look at.
      console.error(`[payments] webhook not settled: ${result.reason} (${normalized.reference})`);
    }
  }

  // Always acknowledge a verified webhook or it will be redelivered.
  return sendJson(res, { received: true });
}

/* --- Order views --------------------------------------------------------- */

const ORDER_NOTICES = {
  paid: "Payment received. A confirmation is on its way to your inbox.",
  payment_failed: "That payment didn't go through. Nothing has been charged.",
};

function routeOrder(req, res, url, ctx, publicId, token) {
  const order = orders.loadPublic(publicId, token);
  if (!order) {
    return sendHtml(res, layout({
      ...shell(ctx, url),
      title: "Track an order",
      body: checkoutTpl.trackForm({ error: "We couldn't find an order with those details." }),
    }), 404);
  }

  const notice = ORDER_NOTICES[url.searchParams.get("notice")] || null;
  sendHtml(res, layout({
    ...shell(ctx, url),
    title: `Order ${order.public_id}`,
    body: checkoutTpl.orderView({
      order,
      title: order.status === "paid" ? "THANK YOU" : "YOUR ORDER",
      intro: notice,
    }),
  }));
}

/** The typed-in route. Redirects to the canonical link so it can be bookmarked. */
function routeOrderLookup(req, res, url, ctx) {
  const id = url.searchParams.get("id");
  const token = url.searchParams.get("token");
  if (!id && !token) {
    return sendHtml(res, layout({
      ...shell(ctx, url),
      title: "Track an order",
      body: checkoutTpl.trackForm({ error: null }),
    }));
  }
  const order = orders.loadPublic(id, token);
  if (!order) {
    return sendHtml(res, layout({
      ...shell(ctx, url),
      title: "Track an order",
      body: checkoutTpl.trackForm({ error: "We couldn't find an order with those details." }),
    }), 404);
  }
  return redirect(res, `/order/${order.public_id}/${order.token}`);
}

/* --- Content pages -------------------------------------------------------- */

const pages = JSON.parse(fs.readFileSync(path.join(config.dataDir, "pages.json"), "utf8"));

/**
 * The cut-off appears in prose on more than one page. It is written as
 * {cutoff} and substituted here, so site.json stays the only place the time
 * is stated — the same rule the countdown and the checkout follow.
 */
function fillTokens(value) {
  if (typeof value === "string") return value.replaceAll("{cutoff}", site.delivery.cutoff_label);
  if (Array.isArray(value)) return value.map(fillTokens);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillTokens(v)]));
  }
  return value;
}

function routeContentPage(req, res, url, ctx, slug) {
  const raw = pages[slug];
  if (!raw || slug.startsWith("_")) return routeNotFound(req, res, url, ctx);
  const page = fillTokens(raw);

  sendHtml(res, layout({
    ...shell(ctx, url),
    title: page.title,
    description: page.subtitle,
    body: contentTpl.page({
      page: page,
      slug,
      // Prices come from the same tables the checkout charges from, so a
      // published fee cannot drift from the one taken.
      zones: shipping.zones(ctx.currency),
      bands: shipping.bands(ctx.currency),
      currency: ctx.currency,
    }),
  }));
}

/* --- Search --------------------------------------------------------------- */

function routeSearch(req, res, url, ctx) {
  const q = String(url.searchParams.get("q") || "").slice(0, 120);
  const result = siteSearch.search(q, ctx.currency);
  sendHtml(res, layout({
    ...shell(ctx, url),
    title: q ? `Search: ${q}` : "Search",
    description: "Search flowers, cakes, cards and occasions.",
    body: searchTpl.searchPage({
      result,
      currency: ctx.currency,
      suggestions: [
        { label: "Flowers", href: "/collections/seasonal" },
        { label: "Cakes", href: "/collections/cakes" },
        { label: "Birthday cards", href: "/cards/birthday" },
        { label: "Design your own card", href: "/cards/blank-canvas" },
        { label: "Weddings", href: "/occasions/weddings" },
        { label: "Work with us", href: "/work-with-us" },
        { label: "Delivery", href: "/pages/delivery" },
      ],
    }),
  }));
}

/* --- Contact -------------------------------------------------------------- */

const EMPTY_CONTACT = { name: "", email: "", order: "", message: "" };

function routeContact(req, res, url, ctx) {
  sendHtml(res, layout({
    ...shell(ctx, url),
    title: "Contact",
    description: "Get in touch with Florence.",
    body: contentTpl.contact({
      values: EMPTY_CONTACT, errors: {}, sent: false, brand: config.brand,
    }),
  }));
}

async function routeContactSubmit(req, res, url, ctx) {
  const form = await readForm(req);
  if (!form) return redirect(res, "/contact");

  const clean = (k, max) => String(form.get(k) || "")
    .replace(/[^\P{C}\n]/gu, " ").trim().slice(0, max);

  const values = {
    name: clean("name", 120),
    email: clean("email", 320),
    order: clean("order", 32).toUpperCase(),
    message: clean("message", 4000),
  };

  const errors = {};
  if (values.name.length < 2) errors.name = "Tell us your name.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(values.email)) {
    errors.email = "We need a working email to reply to.";
  }
  if (values.message.length < 10) errors.message = "A little more detail, please.";
  if (values.order && !/^FLR-[A-Z0-9]{6}$/.test(values.order)) {
    errors.order = "That doesn't look like a Florence order number.";
  }

  // Bots fill the hidden field. Answer exactly as we would a real message, so
  // a bot learns nothing from the response and send nothing.
  const trapped = String(form.get("company") || "").length > 0;

  if (Object.keys(errors).length && !trapped) {
    return sendHtml(res, layout({
      ...shell(ctx, url),
      title: "Contact",
      body: contentTpl.contact({ values, errors, sent: false, brand: config.brand }),
    }), 422);
  }

  if (!trapped) {
    jobs.sendMail({
      to: config.brand.email,
      replyTo: { name: values.name, email: values.email },
      subject: `Website enquiry from ${values.name}${values.order ? ` (${values.order})` : ""}`,
      text: [
        `From: ${values.name} <${values.email}>`,
        values.order ? `Order: ${values.order}` : "",
        "",
        values.message,
      ].filter(Boolean).join("\n"),
    });
  }

  sendHtml(res, layout({
    ...shell(ctx, url),
    title: "Message sent",
    body: contentTpl.contact({
      values: EMPTY_CONTACT, errors: {}, sent: true, brand: config.brand,
    }),
  }));
}

/* --- Account -------------------------------------------------------------- */

const SESSION_COOKIE = "session";

function currentAccount(ctx) {
  return accounts.sessionAccount(ctx.cookies[SESSION_COOKIE]);
}

function renderAccount(res, url, ctx, acc, { notice = null, errors = {} } = {}) {
  sendHtml(res, layout({
    ...shell(ctx, url),
    title: "Your account",
    body: accountTpl.account({
      account: acc,
      orders: accounts.ordersFor(acc.id),
      designs: accounts.designsFor(acc.id),
      addresses: accounts.addressesFor(acc.id),
      reminders: accounts.remindersFor(acc.id),
      notice,
      errors,
    }),
  }));
}

const ACCOUNT_NOTICES = {
  signed_in: "You're signed in.",
  reminder_added: "Reminder added.",
  reminder_removed: "Reminder removed.",
  address_removed: "Address removed.",
};

function routeAccount(req, res, url, ctx) {
  const acc = currentAccount(ctx);
  if (!acc) {
    return sendHtml(res, layout({
      ...shell(ctx, url),
      title: "Sign in",
      description: "Sign in to your Florence account.",
      body: accountTpl.signIn({ email: "", error: null, sent: false }),
    }));
  }
  renderAccount(res, url, ctx, acc, {
    notice: ACCOUNT_NOTICES[url.searchParams.get("notice")] || null,
  });
}

/**
 * Request a sign-in link.
 *
 * The response is the same whether or not the address is known. Telling a
 * visitor "no account with that email" turns this form into a way to find out
 * who shops here.
 */
async function routeSignInStart(req, res, url, ctx) {
  const form = await readForm(req);
  const email = accounts.normalizeEmail(form?.get("email"));

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return sendHtml(res, layout({
      ...shell(ctx, url),
      title: "Sign in",
      body: accountTpl.signIn({
        email: form?.get("email") || "", error: "That doesn't look like an email address.",
        sent: false,
      }),
    }), 422);
  }

  const { token, minutes } = accounts.startSignIn(email);
  const link = `${jobs.siteOrigin()}/account/signin/${encodeURIComponent(token)}`;
  const body = mailTpl.signIn({ url: link, minutes });
  jobs.sendMail({ to: email, subject: body.subject, text: body.text, html: body.html });

  sendHtml(res, layout({
    ...shell(ctx, url),
    title: "Check your email",
    body: accountTpl.signIn({ email, error: null, sent: true }),
  }));
}

function routeSignInComplete(req, res, url, ctx, token) {
  const result = accounts.completeSignIn(token);
  if (!result) {
    return sendHtml(res, layout({
      ...shell(ctx, url),
      title: "Sign in",
      body: accountTpl.signIn({
        email: "", sent: false,
        error: "That link has expired or has already been used. Here's a fresh one.",
      }),
    }), 410);
  }

  context.setCookie(res, SESSION_COOKIE, result.token, {
    httpOnly: true,
    maxAge: result.days * 24 * 60 * 60,
  });
  return redirect(res, "/account?notice=signed_in");
}

async function routeSignOut(req, res, url, ctx) {
  accounts.signOut(ctx.cookies[SESSION_COOKIE]);
  context.setCookie(res, SESSION_COOKIE, "", { httpOnly: true, maxAge: 0 });
  return redirect(res, "/");
}

async function routeAddReminder(req, res, url, ctx) {
  const acc = currentAccount(ctx);
  if (!acc) return redirect(res, "/account");

  const form = await readForm(req);
  const result = accounts.saveReminder(acc.id, {
    name: form?.get("name"),
    occasion: form?.get("occasion"),
    month: form?.get("month"),
    day: form?.get("day"),
    leadDays: form?.get("lead"),
  });

  if (!result.ok) {
    const messages = {
      name: "Who is this reminder for?",
      month: "Pick a month.",
      day: "That day doesn't exist in the month you picked.",
    };
    return renderAccount(res, url, ctx, acc, {
      errors: { [result.error]: messages[result.error] || "Have another look at this." },
    });
  }
  return redirect(res, "/account?notice=reminder_added");
}

async function routeDeleteReminder(req, res, url, ctx) {
  const acc = currentAccount(ctx);
  if (!acc) return redirect(res, "/account");
  const form = await readForm(req);
  accounts.deleteReminder(acc.id, Number(form?.get("id")));
  return redirect(res, "/account?notice=reminder_removed");
}

async function routeDeleteAddress(req, res, url, ctx) {
  const acc = currentAccount(ctx);
  if (!acc) return redirect(res, "/account");
  const form = await readForm(req);
  accounts.deleteAddress(acc.id, Number(form?.get("id")));
  return redirect(res, "/account?notice=address_removed");
}

/* --- Admin ---------------------------------------------------------------- */

const ADMIN_COOKIE = "admin";

/**
 * Wrap an admin handler so it cannot be reached without a session.
 *
 * Everything under /admin goes through this except the sign-in pages, so
 * adding a screen cannot accidentally add an unauthenticated one.
 */
function guarded(handler) {
  return async (req, res, url, ctx, ...rest) => {
    if (!admin.isSignedIn(ctx.cookies[ADMIN_COOKIE])) {
      return sendHtml(res, toString(adminTpl.signIn({
        error: null, ...admin.readConfig(),
      })), 401);
    }
    return handler(req, res, url, ctx, ...rest);
  };
}

/** The two banners every admin screen carries: sandbox payments, unsent mail. */
function adminEnv() {
  const pay = paymentProvider();
  return {
    provider: { mode: pay.mode, reason: pay.reason },
    mail: email.readConfig(),
  };
}

function adminPage(res, { title, active, body, notice = null, problem = null }) {
  sendHtml(res, toString(adminTpl.shell({
    title, active, body, notice, problem, ...adminEnv(),
  })));
}

const ADMIN_NOTICES = {
  fx_refreshed: "Exchange rates refreshed and derived prices updated.",
  prices_saved: "Prices saved.",
  shipping_saved: "Shipping rates saved.",
  status_changed: "Order status updated.",
  notes_saved: "Notes saved.",
  job_retried: "Job put back in the queue.",
  print_queued: "Print job queued.",
  review_status: "Review updated.",
};

/* --- Sign in -------------------------------------------------------------- */

function routeAdminSignInPage(req, res, url, ctx) {
  if (admin.isSignedIn(ctx.cookies[ADMIN_COOKIE])) return redirect(res, "/admin");
  sendHtml(res, toString(adminTpl.signIn({ error: null, ...admin.readConfig() })));
}

async function routeAdminSignIn(req, res, url, ctx) {
  const form = await readForm(req);
  const result = admin.signIn(form?.get("password"), req);

  if (!result.ok) {
    const messages = {
      wrong: "That password is not right.",
      locked: `Too many attempts. Try again in ${result.minutes} minutes.`,
      unconfigured: result.reason,
    };
    return sendHtml(res, toString(adminTpl.signIn({
      error: messages[result.error] || "Could not sign in.",
      ...admin.readConfig(),
    })), 401);
  }

  context.setCookie(res, ADMIN_COOKIE, result.token, {
    httpOnly: true,
    maxAge: result.hours * 60 * 60,
  });
  return redirect(res, "/admin");
}

async function routeAdminSignOut(req, res, url, ctx) {
  admin.signOut(ctx.cookies[ADMIN_COOKIE]);
  context.setCookie(res, ADMIN_COOKIE, "", { httpOnly: true, maxAge: 0 });
  return redirect(res, "/admin/signin");
}

/* --- Screens -------------------------------------------------------------- */

const routeAdminHome = guarded((req, res, url) => {
  adminPage(res, {
    title: "Overview",
    active: "/admin",
    notice: ADMIN_NOTICES[url.searchParams.get("notice")] || null,
    body: adminTpl.overview({ data: admin.dashboard(), actions: admin.recentActions(20) }),
  });
});

const routeAdminOrders = guarded((req, res, url) => {
  const status = url.searchParams.get("status") || null;
  const search = url.searchParams.get("q") || null;
  adminPage(res, {
    title: "Orders",
    active: "/admin/orders",
    body: adminTpl.orders({
      rows: admin.orderList({ status, q: search }),
      status, search, statuses: admin.ORDER_STATUSES,
    }),
  });
});

const routeAdminOrder = guarded((req, res, url, ctx, publicId) => {
  const order = admin.orderDetail(publicId);
  if (!order) return routeNotFound(req, res, url, ctx);
  adminPage(res, {
    title: `Order ${order.public_id}`,
    active: "/admin/orders",
    notice: ADMIN_NOTICES[url.searchParams.get("notice")] || null,
    body: adminTpl.orderDetail({ order, statuses: admin.ORDER_STATUSES }),
  });
});

const routeAdminOrderStatus = guarded(async (req, res, url, ctx, publicId) => {
  const form = await readForm(req);
  const result = admin.setOrderStatus(publicId, form?.get("status"));
  if (!result.ok) {
    const order = admin.orderDetail(publicId);
    if (!order) return routeNotFound(req, res, url, ctx);
    const messages = {
      payment_only: "Only a settled payment can mark an order paid.",
      unknown_status: "That is not a status.",
    };
    return adminPage(res, {
      title: `Order ${order.public_id}`,
      active: "/admin/orders",
      problem: messages[result.error] || "Could not change the status.",
      body: adminTpl.orderDetail({ order, statuses: admin.ORDER_STATUSES }),
    });
  }
  return redirect(res, `/admin/orders/${publicId}?notice=status_changed`);
});

const routeAdminOrderNotes = guarded(async (req, res, url, ctx, publicId) => {
  const form = await readForm(req);
  admin.setOrderNotes(publicId, form?.get("notes"));
  return redirect(res, `/admin/orders/${publicId}?notice=notes_saved`);
});

const routeAdminPrint = guarded((req, res, url) => {
  const includeDone = url.searchParams.get("all") === "1";
  adminPage(res, {
    title: "Print queue",
    active: "/admin/print",
    notice: ADMIN_NOTICES[url.searchParams.get("notice")] || null,
    body: adminTpl.printQueue({ rows: admin.printQueue({ includeDone }), includeDone }),
  });
});

/**
 * Hand the printer a PDF.
 *
 * Streamed from outside the docroot by token and served as an attachment so
 * a click saves the file rather than opening a viewer over the queue.
 */
const routeAdminPrintFile = guarded((req, res, url, ctx, token) => {
  const record = admin.printFileByToken(token);
  if (!record) return routeNotFound(req, res, url, ctx);

  let body;
  try {
    body = fs.readFileSync(jobs.printPath(record.token));
  } catch {
    return routeNotFound(req, res, url, ctx);
  }

  res.writeHead(200, {
    "Content-Type": "application/pdf",
    "Content-Length": body.length,
    "Content-Disposition": `attachment; filename="${record.filename.replace(/[^\w.-]/g, "_")}"`,
    "Cache-Control": "no-store",
  });
  res.end(body);
});

const routeAdminPrintQueueOne = guarded(async (req, res, url) => {
  const form = await readForm(req);
  const itemId = Number(form?.get("item"));
  if (Number.isInteger(itemId)) {
    queue.enqueue("print", { orderItemId: itemId }, { key: `print:${itemId}` });
  }
  return redirect(res, "/admin/print?notice=print_queued");
});

/**
 * Throw a rendered file away and make it again.
 *
 * Both the print_files row and the job have to go: the handler returns early
 * when a row already exists and the queue's dedupe key would refuse a second
 * enqueue of the same key.
 */
const routeAdminPrintRerender = guarded(async (req, res, url) => {
  const form = await readForm(req);
  const itemId = Number(form?.get("item"));
  if (Number.isInteger(itemId)) {
    admin.resetPrint(itemId);
    queue.enqueue("print", { orderItemId: itemId }, { key: `print:${itemId}` });
  }
  return redirect(res, "/admin/print?notice=print_queued");
});

const routeAdminEnquiries = guarded((req, res, url) => {
  const status = url.searchParams.get("status") || null;
  adminPage(res, {
    title: "Enquiries",
    active: "/admin/enquiries",
    notice: ADMIN_NOTICES[url.searchParams.get("notice")] || null,
    body: adminTpl.enquiries({
      rows: enquiries.list({ status }),
      status,
      statuses: enquiries.STATUSES,
      counts: enquiries.counts(),
    }),
  });
});

const routeAdminEnquiryStatus = guarded(async (req, res, url) => {
  const form = await readForm(req);
  const id = Number(form?.get("id"));
  const status = form?.get("status");
  if (Number.isInteger(id) && enquiries.setStatus(id, status).ok) {
    admin.logAction("enquiry_status", `enquiry ${id}`, status);
  }
  return redirect(res, "/admin/enquiries?notice=status_changed");
});

const routeAdminSubscribers = guarded((req, res, url) => {
  const status = ["subscribed", "unsubscribed"].includes(url.searchParams.get("status"))
    ? url.searchParams.get("status") : null;
  adminPage(res, {
    title: "Subscribers",
    active: "/admin/subscribers",
    body: adminTpl.subscribers({
      rows: newsletter.list({ status, limit: 1000 }),
      status,
      counts: newsletter.counts(),
    }),
  });
});

/** Everyone currently subscribed, for importing into a mailing tool. */
const routeAdminSubscribersCsv = guarded((req, res) => {
  const cell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = newsletter.list({ status: "subscribed", limit: 100000 });
  const csv = ["email,signed_up,form", ...rows.map((r) =>
    [r.email, r.created_at, r.source].map(cell).join(","))].join("\r\n") + "\r\n";
  res.writeHead(200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="florence-subscribers-${new Date().toISOString().slice(0, 10)}.csv"`,
    "Cache-Control": "no-store",
  });
  res.end(csv);
});

const routeAdminReviews = guarded((req, res, url) => {
  const status = url.searchParams.get("status") || null;
  adminPage(res, {
    title: "Reviews",
    active: "/admin/reviews",
    notice: ADMIN_NOTICES[url.searchParams.get("notice")] || null,
    body: adminTpl.reviews({
      rows: reviews.list({ status }),
      status,
      statuses: reviews.STATUSES,
      counts: reviews.counts(),
    }),
  });
});

const routeAdminReviewStatus = guarded(async (req, res, url) => {
  const form = await readForm(req);
  const id = Number(form?.get("id"));
  const status = form?.get("status");
  if (Number.isInteger(id) && reviews.setStatus(id, status).ok) {
    admin.logAction("review_status", `review ${id}`, status);
  }
  return redirect(res, "/admin/reviews?notice=review_status");
});

const routeAdminPrices = guarded((req, res, url) => {
  const collection = url.searchParams.get("collection") || null;
  adminPage(res, {
    title: "Prices",
    active: "/admin/prices",
    notice: ADMIN_NOTICES[url.searchParams.get("notice")] || null,
    body: adminTpl.prices({
      rows: admin.priceRows(collection),
      collections: q.collections(),
      collection,
    }),
  });
});

/**
 * Save the price grid.
 *
 * Only fields whose value actually differs are written, so submitting the
 * page untouched does not stamp every FX-derived price as manual and freeze
 * the whole catalogue against future refreshes.
 */
const routeAdminPricesSave = guarded(async (req, res, url) => {
  const form = await readForm(req, 256 * 1024);
  if (!form) return redirect(res, "/admin/prices");

  const current = new Map();
  for (const row of admin.priceRows()) {
    for (const [code, pr] of Object.entries(row.prices)) {
      current.set(`${row.variant_id}_${code}`, pr);
    }
  }

  let changed = 0;
  for (const [field, value] of form.entries()) {
    const m = /^p_(\d+)_([A-Z]{3})$/.exec(field);
    if (!m) continue;
    const [, variantId, code] = m;
    const existing = current.get(`${variantId}_${code}`);
    const dp = money.CURRENCIES[code]?.decimals ?? 2;
    const was = existing ? (existing.amount_minor / 10 ** dp).toFixed(dp) : "";
    if (String(value).trim() === was) continue;
    if (admin.setPrice(Number(variantId), code, value).ok) changed++;
  }

  return redirect(res, `/admin/prices?notice=prices_saved&changed=${changed}`);
});

const routeAdminShipping = guarded((req, res, url) => {
  adminPage(res, {
    title: "Shipping",
    active: "/admin/shipping",
    notice: ADMIN_NOTICES[url.searchParams.get("notice")] || null,
    body: adminTpl.shippingRates({ rows: admin.shippingRows() }),
  });
});

const routeAdminShippingSave = guarded(async (req, res, url) => {
  const form = await readForm(req, 256 * 1024);
  if (!form) return redirect(res, "/admin/shipping");

  const current = new Map();
  for (const row of admin.shippingRows()) {
    for (const [code, rate] of Object.entries(row.rates)) {
      current.set(`${row.kind}_${row.code}_${code}`, rate);
    }
  }

  for (const [field, value] of form.entries()) {
    const m = /^s_(zone|band)_([A-Z_0-9]+)_([A-Z]{3})$/.exec(field);
    if (!m) continue;
    const [, kind, code, cur] = m;
    const existing = current.get(`${kind}_${code}_${cur}`);
    const dp = money.CURRENCIES[cur]?.decimals ?? 2;
    const was = existing ? (existing.amount_minor / 10 ** dp).toFixed(dp) : "";
    if (String(value).trim() === was) continue;
    admin.setShippingRate(kind, code, cur, value);
  }

  return redirect(res, "/admin/shipping?notice=shipping_saved");
});

const routeAdminCards = guarded((req, res, url) => {
  adminPage(res, {
    title: "Cards",
    active: "/admin/cards",
    body: adminTpl.cards({
      rows: admin.cardTemplateRows(),
      layouts: admin.cardLayoutRows(),
    }),
  });
});

const routeAdminJobs = guarded((req, res, url) => {
  const kind = url.searchParams.get("kind") || null;
  adminPage(res, {
    title: "Jobs",
    active: "/admin/jobs",
    notice: ADMIN_NOTICES[url.searchParams.get("notice")] || null,
    body: adminTpl.jobs({
      rows: queue.recent(kind, 120),
      kind,
      kinds: ["email", "print", "ecard", "video", "daily"],
    }),
  });
});

const routeAdminJobRetry = guarded(async (req, res, url) => {
  const form = await readForm(req);
  const id = Number(form?.get("id"));
  if (Number.isInteger(id) && queue.retry(id)) {
    admin.logAction("job_retry", `job ${id}`, "");
  }
  const back = form?.get("back") === "/admin/print" ? "/admin/print" : "/admin/jobs";
  return redirect(res, `${back}?notice=job_retried`);
});

/**
 * Refresh FX by hand.
 *
 * The one admin action that reaches the network, so it is a POST and it
 * reports what happened rather than silently succeeding. A failure leaves
 * every previous rate in place.
 */
const routeAdminFxRefresh = guarded(async (req, res, url) => {
  try {
    const result = await fx.refresh();
    const written = fx.derivePrices();
    const shippingWritten = shipping.deriveRates();
    admin.logAction("fx_refresh", "rates",
      `${result.updated.length} rates, ${written} prices, ${shippingWritten} shipping`);
    return redirect(res, "/admin?notice=fx_refreshed");
  } catch (err) {
    admin.logAction("fx_refresh_failed", "rates", err.message);
    return adminPage(res, {
      title: "Overview",
      active: "/admin",
      problem: `Could not refresh rates: ${err.message}. The previous rates are unchanged.`,
      body: adminTpl.overview({ data: admin.dashboard(), actions: admin.recentActions(20) }),
    });
  }
});

/* --- Event work ----------------------------------------------------------- */

function routeOccasions(req, res, url, ctx) {
  sendHtml(res, layout({
    ...shell(ctx, url),
    title: "Occasions",
    description: "Weddings, wedding cakes, birthdays, graduations and airport welcomes. Flowers for the days people plan for.",
    body: workTpl.occasions({
      services: q.workCategories("service", "occasions").map((c) => withBorrowedHero(c, ctx.currency)),
    }),
  }));
}

function withBorrowedHero(c, currency) {
  if (c.hero || !BORROWED_HERO[c.slug]) return c;
  return { ...c, hero: borrowedHero(BORROWED_HERO[c.slug], currency) };
}

/**
 * A product photograph standing in as a page's lead image, for the pages that
 * have no photography of their own yet: the corporate page borrows the gift
 * box, the quote page borrows a bouquet.
 */
function borrowedHero(slug, currency) {
  const [p] = q.productsBySlugs([slug], currency);
  return p && p.srcset ? { srcset: p.srcset, alt: p.alt, width: null, height: null } : null;
}

function routeWorkWithUs(req, res, url, ctx) {
  const quote = workTpl.REQUESTS.quote;
  const services = q.workCategories("service", "work").map((c) => withBorrowedHero(c, ctx.currency));
  sendHtml(res, layout({
    ...shell(ctx, url),
    title: "Work with us",
    description: "Partnerships, corporate gifting and custom quotes: Florence for brands and companies.",
    body: workTpl.workWithUs({
      services,
      partners: site.home.press.items,
      quote: { ...quote, hero: borrowedHero("rose-cask-arrangement", ctx.currency), cta: "Ask for a quote" },
    }),
  }));
}

/** Pages with no photography yet and the product whose picture leads them meanwhile. */
const BORROWED_HERO = { corporate: "florence-luxe-box", graduations: "sunlit-garden" };

/** What the corporate page shows in place of photography until some arrives. */
const CORPORATE_PRODUCTS = [
  "florence-luxe-box", "the-grand-gesture", "sweet-indulgence", "love-note",
  "bento-box", "celebration-cake",
];

function renderWork(res, url, ctx, category, extra = {}) {
  const isCase = category.kind === "case";
  // A parent with no photographs of its own opens on its first case's lead
  // picture rather than a bare heading: the partnerships page is the gigs.
  if (!isCase && !category.images.length) {
    const lead = category.children.map((k) => k.hero).find(Boolean)
      || (BORROWED_HERO[category.slug] ? borrowedHero(BORROWED_HERO[category.slug], ctx.currency) : null);
    if (lead) category = { ...category, images: [{ ...lead, featured: 1 }] };
  }
  if (category.slug === "corporate") {
    extra = { products: q.productsBySlugs(CORPORATE_PRODUCTS, ctx.currency), currency: ctx.currency, ...extra };
  }
  if (category.slug === "partnerships") {
    extra = { partners: site.home.press.items, ...extra };
  }
  sendHtml(res, layout({
    ...shell(ctx, url),
    title: category.title,
    description: category.lede,
    // A service page opens on a full-bleed photograph, so the header sits over
    // it exactly as it does on the home page's hero.
    overHero: !isCase && category.images.length > 0,
    body: isCase
      ? workTpl.caseStudy({ category, brand: config.brand, ...extra })
      : workTpl.service({ category, brand: config.brand, ...extra }),
  }));
}

/** The old events page moved when Work With Us arrived. */
const WORK_MOVED = { events: "/work-with-us/partnerships" };

/**
 * A work page is served under the prefix its section names; the other prefix
 * redirects rather than duplicating the page, so there is one URL to share.
 */
function workUnder(prefix) {
  return (req, res, url, ctx, slug) => {
    if (WORK_MOVED[slug]) return redirect(res, WORK_MOVED[slug], "/work-with-us", 301);
    const category = q.workCategory(slug);
    if (!category) return routeNotFound(req, res, url, ctx);
    if (!category.href.startsWith(prefix + "/")) return redirect(res, category.href, "/", 301);
    renderWork(res, url, ctx, category);
  };
}
const routeWork = workUnder("/occasions");
const routeWorkBrand = workUnder("/work-with-us");

/**
 * An enquiry about a service.
 *
 * Stored *and* emailed. The email is how the team hears about it today; the
 * row is so that an email which bounces or is filed into the wrong folder, is
 * not an enquiry lost — and this is the top of the funnel for the most
 * valuable work the business does.
 */
async function routeEnquire(req, res, url, ctx, slug) {
  const category = q.workCategory(slug);
  if (!category) return routeNotFound(req, res, url, ctx);

  const form = await readForm(req);
  if (!form) return redirect(res, category.href);

  const clean = (k, max = 200) => String(form.get(k) || "")
    .replace(/[^\P{C}\n]/gu, " ").trim().slice(0, max);

  const values = {
    name: clean("name", 120),
    email: clean("email", 320),
    phone: clean("phone", 40),
    event_date: clean("event_date", 40),
    venue: clean("venue", 200),
    guests: clean("guests", 120),
    message: clean("message", 4000),
  };

  const errors = {};
  if (values.name.length < 2) errors.name = "Tell us your name.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(values.email)) {
    errors.email = "We need a working email to reply to.";
  }
  if (values.message.length < 10) errors.message = "A little more detail, please.";

  // Bots fill the hidden field. They get the same thank-you page and nothing
  // is stored or sent, so the response teaches them nothing.
  const trapped = String(form.get("company") || "").length > 0;

  if (Object.keys(errors).length && !trapped) {
    return renderWork(res, url, ctx, category, { values, errors });
  }

  if (!trapped) {
    const saved = enquiries.create({ category: slug, ...values });
    // The form's labels, shortened for the email: a form can afford
    // "Flight number, if you have it" and a column of colons cannot.
    const labels = Object.fromEntries(
      (workTpl.FIELDS[slug] || workTpl.FIELDS.partnerships)
        .map(([name, label]) => [name, label.split(",")[0]])
    );
    const used = ["event_date", "venue", "guests"].filter((k) => values[k]);
    const pad = Math.max(6, ...used.map((k) => (labels[k] || k).length));
    const line = (k, fallback) => `${(labels[k] || fallback).padEnd(pad)} : ${values[k]}`;
    jobs.sendMail({
      to: config.brand.email,
      replyTo: { name: values.name, email: values.email },
      subject: `${category.title} enquiry from ${values.name} (${saved.reference})`,
      text: [
        `${category.title} enquiry — ${saved.reference}`,
        "",
        `${"From".padEnd(pad)} : ${values.name} <${values.email}>`,
        values.phone ? `${"Phone".padEnd(pad)} : ${values.phone}` : "",
        values.event_date ? line("event_date", "Date") : "",
        values.venue ? line("venue", "Venue") : "",
        values.guests ? line("guests", "Guests") : "",
        "",
        values.message,
        "",
        `Saved as ${saved.reference}. Reply to this email to answer them directly.`,
      ].filter(Boolean).join("\n"),
      key: `enquiry:${saved.id}`,
    });
  }

  // Re-render the page with the form replaced by the thank-you, rather than
  // redirecting: the customer stays with the photographs they were looking at.
  return renderWork(res, url, ctx, category, { sent: true });
}

/* --- Request forms: custom flowers, custom card, a quote ------------------ */

function renderRequest(res, url, ctx, r, extra = {}) {
  sendHtml(res, layout({
    ...shell(ctx, url),
    title: r.title,
    description: r.lede,
    body: workTpl.request({ req: r, brand: config.brand, ...extra }),
  }));
}

function requestRoute(key) {
  const r = workTpl.REQUESTS[key];
  return (req, res, url, ctx) => renderRequest(res, url, ctx, r, requestPrefill(key, url, ctx));
}

/**
 * Arriving from the catalogue (?design=W040) or the Christmas planner
 * (?christmas-lights=2&...) fills in the message, so the customer starts
 * from what they chose rather than a blank box.
 */
function requestPrefill(key, url, ctx) {
  const { priceOf } = pricing(ctx.currency);
  if (key === "custom-flowers") {
    const item = catalogueByRef.get(String(url.searchParams.get("design") || "").toUpperCase());
    if (!item) return {};
    const price = item.price_kind === "fixed" ? ` at ${priceOf(item.price)}`
      : item.price_kind === "from" ? ` (arrangement fee from ${priceOf(item.price)})` : "";
    return {
      picked: { ...item, priceLabel: price.replace(/^ at /, "").replace(/^ \(|\)$/g, "") },
      values: { message: `I'd like design ${item.ref} from your catalogue${price}.\n\n` },
    };
  }
  if (key === "christmas-installation") {
    const message = christmasTpl.planMessage(url.searchParams, christmasProducts(ctx.currency), priceOf);
    return message ? { values: { message } } : {};
  }
  return {};
}

function requestSubmit(key) {
  const r = workTpl.REQUESTS[key];
  return async (req, res, url, ctx) => {
    const form = await readForm(req);
    if (!form) return redirect(res, r.href);
    const clean = (k, max = 200) => String(form.get(k) || "")
      .replace(/[^\P{C}\n]/gu, " ").trim().slice(0, max);
    const values = {
      name: clean("name", 120), email: clean("email", 320), phone: clean("phone", 40),
      event_date: clean("event_date", 40), venue: clean("venue", 200),
      guests: clean("guests", 120), message: clean("message", 4000),
    };
    const errors = {};
    if (values.name.length < 2) errors.name = "Tell us your name.";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(values.email)) errors.email = "We need a working email to reply to.";
    if (values.message.length < 10) errors.message = "A little more detail, please.";
    const trapped = String(form.get("company") || "").length > 0;
    if (Object.keys(errors).length && !trapped) return renderRequest(res, url, ctx, r, { values, errors });
    if (!trapped) {
      const saved = enquiries.create({ category: r.slug, ...values });
      const labels = Object.fromEntries(workTpl.FIELDS[r.slug].map(([n, l]) => [n, l.split(",")[0]]));
      const used = ["event_date", "venue", "guests"].filter((k) => values[k]);
      const pad = Math.max(6, ...used.map((k) => labels[k].length));
      jobs.sendMail({
        to: config.brand.email,
        replyTo: { name: values.name, email: values.email },
        subject: `${r.title} request from ${values.name} (${saved.reference})`,
        text: [
          `${r.title} request. ${saved.reference}`,
          "",
          `${"From".padEnd(pad)} : ${values.name} <${values.email}>`,
          values.phone ? `${"Phone".padEnd(pad)} : ${values.phone}` : "",
          ...used.map((k) => `${labels[k].padEnd(pad)} : ${values[k]}`),
          "",
          values.message,
          "",
          `Saved as ${saved.reference}. Reply to this email to answer them directly.`,
        ].filter(Boolean).join("\n"),
        key: `enquiry:${saved.id}`,
      });
    }
    return renderRequest(res, url, ctx, r, { sent: true });
  };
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

/**
 * A QR code for the editor's canvas, so a link element shows the code it will
 * print. Same generator as the print file; the browser only ever sees an SVG.
 */
function routeQr(req, res, url) {
  const raw = String(url.searchParams.get("u") || "").slice(0, cardModel.kit.limits.qr_url_max || 300);
  let target = "";
  try {
    const u = new URL(raw);
    if (u.protocol === "https:" || u.protocol === "http:") target = u.href;
  } catch { /* fall through to 400 */ }
  const color = /^#[0-9a-f]{6}$/i.test(url.searchParams.get("c") || "")
    ? url.searchParams.get("c").toLowerCase() : "#111111";
  if (!target) { res.writeHead(400, { "Content-Type": "text/plain" }); return res.end("bad url"); }
  const svg = qrCodes.svg(target, color);
  if (!svg) { res.writeHead(500, { "Content-Type": "text/plain" }); return res.end("qr failed"); }
  res.writeHead(200, {
    "Content-Type": "image/svg+xml; charset=utf-8",
    "Cache-Control": "public, max-age=86400",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(svg);
}

/* --- Search engines ------------------------------------------------------- */

function routeRobots(req, res) {
  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" });
  res.end([
    "User-agent: *",
    "Disallow: /admin",
    "Disallow: /cart",
    "Disallow: /checkout",
    "Disallow: /account",
    "Disallow: /order/",
    "Disallow: /api/",
    "Disallow: /webhooks/",
    "",
    `Sitemap: ${config.siteOrigin}/sitemap.xml`,
    "",
  ].join("\n"));
}

/** Every public page, built from the same tables the pages render from. */
function routeSitemap(req, res) {
  const paths = new Set(["/", "/christmas", "/christmas/installation", "/collections", "/catalogue", "/cards", "/occasions", "/work-with-us",
    "/work-with-us/quote", "/flowers/custom", "/cards/custom", "/reviews", "/contact"]);
  for (const c of q.collections()) paths.add(`/collections/${c.slug}`);
  for (const p of q.allProducts(fx.availableCurrencies()[0] || "KES", 1000)) paths.add(`/products/${p.slug}`);
  for (const list of Object.values(q.cardCategories())) for (const c of list) paths.add(`/cards/${c.slug}`);
  for (const c of q.workCategories()) paths.add(c.href);
  for (const slug of Object.keys(pages)) if (!slug.startsWith("_")) paths.add(`/pages/${slug}`);

  const esc = (u) => u.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[...paths].map((p) => `  <url><loc>${esc(config.siteOrigin + p)}</loc></url>`).join("\n")}
</urlset>
`;
  res.writeHead(200, { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" });
  res.end(body);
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
  { method: "GET",  pattern: /^\/checkout$/,             handler: routeCheckout },
  { method: "POST", pattern: /^\/checkout$/,             handler: routeCheckoutSubmit },
  { method: "GET",  pattern: /^\/checkout\/pay$/,        handler: routeInlinePayment },
  { method: "GET",  pattern: /^\/checkout\/sandbox$/,    handler: routeSandboxPayment },
  { method: "POST", pattern: /^\/checkout\/sandbox$/,    handler: routeSandboxSettle },
  { method: "GET",  pattern: /^\/checkout\/return$/,     handler: routeCheckoutReturn },
  { method: "POST", pattern: /^\/webhooks\/paystack$/,   handler: routePaystackWebhook },
  { method: "GET",  pattern: /^\/order$/,                handler: routeOrderLookup },
  { method: "GET",  pattern: /^\/admin$/,                     handler: routeAdminHome },
  { method: "GET",  pattern: /^\/admin\/signin$/,             handler: routeAdminSignInPage },
  { method: "POST", pattern: /^\/admin\/signin$/,             handler: routeAdminSignIn },
  { method: "POST", pattern: /^\/admin\/signout$/,            handler: routeAdminSignOut },
  { method: "GET",  pattern: /^\/admin\/orders$/,             handler: routeAdminOrders },
  { method: "GET",  pattern: /^\/admin\/orders\/(FLR-[A-Za-z0-9]{6})$/, handler: routeAdminOrder },
  { method: "POST", pattern: /^\/admin\/orders\/(FLR-[A-Za-z0-9]{6})\/status$/, handler: routeAdminOrderStatus },
  { method: "POST", pattern: /^\/admin\/orders\/(FLR-[A-Za-z0-9]{6})\/notes$/,  handler: routeAdminOrderNotes },
  { method: "GET",  pattern: /^\/admin\/print$/,              handler: routeAdminPrint },
  { method: "POST", pattern: /^\/admin\/print\/queue$/,       handler: routeAdminPrintQueueOne },
  { method: "POST", pattern: /^\/admin\/print\/rerender$/,    handler: routeAdminPrintRerender },
  { method: "GET",  pattern: /^\/admin\/print\/([a-f0-9]{32})$/, handler: routeAdminPrintFile },
  { method: "GET",  pattern: /^\/admin\/enquiries$/,          handler: routeAdminEnquiries },
  { method: "POST", pattern: /^\/admin\/enquiries\/status$/,   handler: routeAdminEnquiryStatus },
  { method: "GET",  pattern: /^\/admin\/subscribers$/,        handler: routeAdminSubscribers },
  { method: "GET",  pattern: /^\/admin\/subscribers\.csv$/,    handler: routeAdminSubscribersCsv },
  { method: "GET",  pattern: /^\/admin\/reviews$/,            handler: routeAdminReviews },
  { method: "POST", pattern: /^\/admin\/reviews\/status$/,     handler: routeAdminReviewStatus },
  { method: "GET",  pattern: /^\/admin\/prices$/,             handler: routeAdminPrices },
  { method: "POST", pattern: /^\/admin\/prices$/,             handler: routeAdminPricesSave },
  { method: "GET",  pattern: /^\/admin\/shipping$/,           handler: routeAdminShipping },
  { method: "POST", pattern: /^\/admin\/shipping$/,           handler: routeAdminShippingSave },
  { method: "GET",  pattern: /^\/admin\/cards$/,              handler: routeAdminCards },
  { method: "GET",  pattern: /^\/admin\/jobs$/,               handler: routeAdminJobs },
  { method: "POST", pattern: /^\/admin\/jobs\/retry$/,        handler: routeAdminJobRetry },
  { method: "POST", pattern: /^\/admin\/fx\/refresh$/,        handler: routeAdminFxRefresh },
  { method: "GET",  pattern: /^\/account$/,              handler: routeAccount },
  { method: "POST", pattern: /^\/account\/signin$/,       handler: routeSignInStart },
  { method: "GET",  pattern: /^\/account\/signin\/([A-Za-z0-9_-]{20,120})$/, handler: routeSignInComplete },
  { method: "POST", pattern: /^\/account\/signout$/,      handler: routeSignOut },
  { method: "POST", pattern: /^\/account\/reminder$/,     handler: routeAddReminder },
  { method: "POST", pattern: /^\/account\/reminder\/delete$/, handler: routeDeleteReminder },
  { method: "POST", pattern: /^\/account\/address\/delete$/,  handler: routeDeleteAddress },
  { method: "GET",  pattern: /^\/occasions$/,                    handler: routeOccasions },
  { method: "GET",  pattern: /^\/occasions\/([a-z0-9-]+)$/,       handler: routeWork },
  { method: "POST", pattern: /^\/occasions\/([a-z0-9-]+)$/,       handler: routeEnquire },
  { method: "GET",  pattern: /^\/work-with-us$/,                 handler: routeWorkWithUs },
  { method: "GET",  pattern: /^\/work-with-us\/quote$/,          handler: requestRoute("quote") },
  { method: "POST", pattern: /^\/work-with-us\/quote$/,          handler: requestSubmit("quote") },
  { method: "GET",  pattern: /^\/work-with-us\/([a-z0-9-]+)$/,    handler: routeWorkBrand },
  { method: "POST", pattern: /^\/work-with-us\/([a-z0-9-]+)$/,    handler: routeEnquire },
  { method: "GET",  pattern: /^\/flowers\/custom$/,              handler: requestRoute("custom-flowers") },
  { method: "POST", pattern: /^\/flowers\/custom$/,              handler: requestSubmit("custom-flowers") },
  { method: "GET",  pattern: /^\/cards\/custom$/,                handler: requestRoute("custom-card") },
  { method: "POST", pattern: /^\/cards\/custom$/,                handler: requestSubmit("custom-card") },
  { method: "GET",  pattern: /^\/catalogue$/,                    handler: routeCatalogue },
  { method: "GET",  pattern: /^\/christmas$/,                    handler: routeChristmas },
  { method: "GET",  pattern: /^\/christmas\/installation$/,       handler: requestRoute("christmas-installation") },
  { method: "POST", pattern: /^\/christmas\/installation$/,       handler: requestSubmit("christmas-installation") },
  { method: "GET",  pattern: /^\/reviews$/,                      handler: routeReviews },
  { method: "POST", pattern: /^\/reviews$/,                      handler: routeReviewSubmit },
  { method: "POST", pattern: /^\/api\/newsletter$/,               handler: routeNewsletterSubscribe },
  { method: "GET",  pattern: /^\/newsletter\/unsubscribe\/([A-Za-z0-9_-]{20,40})$/, handler: routeNewsletterUnsubscribePage },
  { method: "POST", pattern: /^\/newsletter\/unsubscribe\/([A-Za-z0-9_-]{20,40})$/, handler: routeNewsletterUnsubscribe },
  { method: "GET",  pattern: /^\/contact$/,              handler: routeContact },
  { method: "POST", pattern: /^\/contact$/,              handler: routeContactSubmit },
  { method: "GET",  pattern: /^\/pages\/([a-z0-9-]+)$/,  handler: routeContentPage },
  { method: "GET",  pattern: /^\/order\/(FLR-[A-Z0-9]{6})\/([a-f0-9]{32})$/, handler: routeOrder },
  { method: "GET",  pattern: /^\/search$/,                    handler: routeSearch },
  { method: "GET",  pattern: /^\/cards$/,                     handler: routeCardsIndex },
  { method: "GET",  pattern: /^\/cards\/([a-z0-9-]+)$/,        handler: routeCardCategory },
  { method: "GET",  pattern: /^\/cards\/([a-z0-9-]+)\/design$/, handler: routeCardEditor },
  { method: "POST", pattern: /^\/cards\/([a-z0-9-]+)\/start$/,  handler: routeCardStart },
  { method: "PUT",  pattern: /^\/api\/cards\/([a-z0-9-]+)\/design$/,  handler: routeCardSave },
  { method: "POST", pattern: /^\/api\/cards\/([a-z0-9-]+)\/upload$/,  handler: routeCardUpload },
  { method: "POST", pattern: /^\/api\/cards\/([a-z0-9-]+)\/preview$/, handler: routeCardPreview },
  { method: "GET",  pattern: /^\/api\/cards\/([a-z0-9-]+)\/group$/,   handler: routeCardGroupGet },
  { method: "POST", pattern: /^\/api\/cards\/([a-z0-9-]+)\/group$/,   handler: routeCardGroupPost },
  { method: "GET",  pattern: /^\/api\/cards\/([a-z0-9-]+)\/video$/,   handler: routeCardVideoGet },
  { method: "POST", pattern: /^\/api\/cards\/([a-z0-9-]+)\/video$/,   handler: routeCardVideoPost },
  { method: "DELETE", pattern: /^\/api\/cards\/([a-z0-9-]+)\/video$/, handler: routeCardVideoDelete },
  { method: "GET",  pattern: /^\/cards\/video\/([A-Za-z0-9_-]{16,64})\/(video\.mp4|poster\.jpg)$/, handler: routeCardVideoFile },
  { method: "GET",  pattern: /^\/v\/([A-Za-z0-9_-]{16,64})$/,          handler: routeVideoPage },
  { method: "GET",  pattern: /^\/cards\/sign\/([A-Za-z0-9_-]{16,64})$/, handler: routeCardSign },
  { method: "POST", pattern: /^\/cards\/sign\/([A-Za-z0-9_-]{16,64})$/, handler: routeCardSignPost },
  { method: "GET",  pattern: /^\/cards\/upload\/([A-Za-z0-9_-]{16,64})$/, handler: routeCardUploadFile },
  { method: "GET",  pattern: /^\/api\/qr$/,                     handler: routeQr },
  { method: "GET",  pattern: /^\/robots\.txt$/,                 handler: routeRobots },
  { method: "GET",  pattern: /^\/sitemap\.xml$/,                handler: routeSitemap },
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

    // HEAD is answered by the GET handler; Node drops the body for a HEAD
    // response itself. Uptime checks and link crawlers HEAD the home page.
    const method = req.method === "HEAD" ? "GET" : req.method;
    for (const route of ROUTES) {
      if (route.method !== method) continue;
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
  // The queue runs inside the web process: this is one small site and a
  // separate worker would double the deployment for no benefit. The timer is
  // unref'd, so it never delays a shutdown.
  queue.startWorker();
  jobs.ensureDailyScheduled();
  const mailCfg = email.readConfig();
  if (!mailCfg.configured) {
    console.log(`[mail] ${mailCfg.reason} — writing messages to data/mail instead of sending`);
  }
});
