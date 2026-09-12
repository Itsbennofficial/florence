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
  // og:image, canonical, and the links in outbound mail.
  siteOrigin: (process.env.SITE_ORIGIN || "").replace(/\/+$/, "")
    || `http://localhost:${Number(process.env.PORT || 8091)}`,
};

module.exports = { config, ROOT };
