"use strict";

const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");

const config = {
  root: ROOT,
  publicDir: path.join(ROOT, "public"),
  dataDir: path.join(ROOT, "data"),
  uploadsDir: path.join(ROOT, "data", "uploads"),
  dbPath: process.env.FLORENCE_DB || path.join(ROOT, "data", "florence.db"),

  port: Number(process.env.PORT || 8091),
  host: process.env.HOST || "127.0.0.1",
  env: process.env.NODE_ENV || "development",

  // Trust the proxy's forwarded client IP only when we are actually behind one.
  trustProxy: process.env.TRUST_PROXY === "1",

  brand: {
    name: "Florence",
    handle: "7lorence",
    homeTitle: "Florence (7lorence) | Flowers, Cakes & Gifts Delivered in Nairobi",
    legalName: "Florence Flowers",
    strapline: "Blossom in the garden of life",
    tagline: "Flowers, cakes and moments — delivered across Nairobi.",
    email: "From7lorence@gmail.com",
    // WhatsApp is how a Nairobi flower business actually gets contacted, so it
    // is a first-class channel here rather than a footer afterthought.
    whatsapp: "https://wa.me/254738142235",
    whatsappNumber: "+254 738 142 235",
    instagram: "https://www.instagram.com/7lorence",
    tiktok: "https://www.tiktok.com/@71orence",
    x: "https://x.com/71orence",
  },

  // Absolute origin, needed wherever a URL has to survive leaving the site —
  // og:image, canonical and the links in outbound mail.
  siteOrigin: (process.env.SITE_ORIGIN || "").replace(/\/+$/, "")
    || `http://localhost:${Number(process.env.PORT || 8091)}`,

  // Stamped onto every stylesheet and script URL (?v=...), so a deploy is a
  // new URL and no browser or proxy can keep serving the old file. Taken from
  // the newest stylesheet or script on disk, so it changes exactly when they do.
  assetVersion: null,
};
config.assetVersion = assetVersion();

function assetVersion() {
  const fs = require("node:fs");
  let newest = 0;
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      const st = fs.statSync(full);
      if (st.isDirectory()) walk(full);
      else if (/\.(css|js)$/.test(name)) newest = Math.max(newest, st.mtimeMs);
    }
  };
  for (const sub of ["styles", "js", "fonts"]) {
    const dir = path.join(config.publicDir, sub);
    if (fs.existsSync(dir)) walk(dir);
  }
  return Math.round(newest / 1000).toString(36);
}

module.exports = { config, ROOT };
