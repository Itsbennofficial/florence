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
    tagline: "Flowers, cakes and moments — delivered across Nairobi.",
    email: "hello@florence.co.ke",
    instagram: "https://www.instagram.com/",
    tiktok: "https://www.tiktok.com/",
  },
};

module.exports = { config, ROOT };
