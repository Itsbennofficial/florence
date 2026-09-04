"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const { config } = require("./config");
const { serveStatic } = require("./static");
const q = require("./queries");
const money = require("./money");
const { layout } = require("../templates/layout");
const { home } = require("../templates/home");

const site = JSON.parse(fs.readFileSync(path.join(config.dataDir, "site.json"), "utf8"));
const hero = JSON.parse(fs.readFileSync(path.join(config.dataDir, "hero.json"), "utf8"));

/* --- Helpers -------------------------------------------------------------- */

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

function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/**
 * Presentment currency for this request. Geo detection lands in phase 2; for
 * now an explicit choice wins and everything else falls back to the default.
 */
function currencyFor(req) {
  const cookies = parseCookies(req.headers.cookie);
  return money.normalize(cookies.currency);
}

/* --- Routes --------------------------------------------------------------- */

function routeHome(req, res) {
  const currency = currencyFor(req);
  const featured = q.productsByCollection(site.home.featured.collection, currency, 12);
  const gallery = q.media("gallery", 30);
  const clips = q.videosByFile();

  sendHtml(res, layout({
    title: null,
    description: config.brand.tagline,
    overHero: true,
    nav: site.nav,
    footerContent: site.footer,
    state: { announcement: site.announcement },
    body: home({ content: site, featured, gallery, clips, hero, currency }),
  }));
}

function routeNotFound(req, res) {
  sendHtml(res, layout({
    title: "Page not found",
    nav: site.nav,
    footerContent: site.footer,
    state: { announcement: site.announcement },
    body: require("../server/render").html`
      <section class="section">
        <div class="wrap richtext">
          <h1>Page not found</h1>
          <p class="measure richtext__body">That page doesn't exist. Try the collections instead.</p>
          <div class="btn-row btn-row--center"><a class="btn" href="/collections">Shop all</a></div>
        </div>
      </section>`,
  }), 404);
}

const ROUTES = [
  { method: "GET", path: "/", handler: routeHome },
  { method: "GET", path: "/api/health", handler: (req, res) => sendJson(res, { ok: true }) },
];

/* --- Server --------------------------------------------------------------- */

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const pathname = url.pathname.replace(/\/{2,}/g, "/");

  try {
    if (req.method === "GET" || req.method === "HEAD") {
      if (pathname !== "/" && serveStatic(req, res, pathname)) return;
    }

    const route = ROUTES.find((r) => r.method === req.method && r.path === pathname);
    if (route) return route.handler(req, res, url);

    routeNotFound(req, res);
  } catch (err) {
    console.error(`[error] ${req.method} ${pathname}:`, err);
    if (!res.headersSent) sendHtml(res, "<h1>Something went wrong</h1>", 500);
    else res.end();
  }
});

server.listen(config.port, config.host, () => {
  console.log(`[florence] listening on http://${config.host}:${config.port} (${config.env})`);
});
