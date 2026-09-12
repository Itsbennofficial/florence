"use strict";

const { html, raw, cx, toString } = require("../server/render");
const { icons, currencySwitcher } = require("./components");
const { config } = require("../server/config");

function header({ nav, overHero, cartCount = 0, currency }) {
  return html`<header class="${cx("header", overHero && "header--over-hero")}" data-header>
    <div class="wrap header__inner">
      <nav class="header__nav" aria-label="Primary">
        <ul class="header__nav-list">
          ${nav.map((item) => html`<li class="${item.children ? "has-menu" : ""}">
            <a class="header__nav-link" href="${item.href}">${item.label}${
              item.children ? icons.caret : ""
            }</a>
            ${item.children
              ? html`<ul class="header__submenu">
                  ${item.children.map((child) => html`<li>
                    <a href="${child.href}">${child.label}</a>
                  </li>`)}
                </ul>`
              : ""}
          </li>`)}
        </ul>
      </nav>

      <button class="header__burger" type="button" data-menu-open aria-label="Open menu"
              aria-expanded="false" aria-controls="menu-drawer">${icons.burger}</button>

      <a class="header__logo" href="/">
        <img src="/img/brand/logo-ink.svg" alt="${config.brand.name}" width="125" height="100">
      </a>

      <div class="header__actions">
        ${currency ? html`<div class="header__currency">${currencySwitcher(currency)}</div>` : ""}
        <a class="header__icon" href="/search" aria-label="Search">${icons.search}</a>
        <a class="header__icon" href="/account" aria-label="Account">${icons.account}</a>
        <a class="header__icon" href="/cart" aria-label="Cart">
          ${icons.bag}<span class="cart-count" data-cart-count>${cartCount}</span>
        </a>
      </div>
    </div>
  </header>

  <div class="drawer" id="menu-drawer" data-drawer hidden>
    <div class="drawer__scrim" data-drawer-close></div>
    <nav class="drawer__panel" aria-label="Menu">
      <div class="drawer__top">
        <span class="drawer__title">Menu</span>
        <button class="drawer__close" type="button" data-drawer-close aria-label="Close menu">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19"/></svg>
        </button>
      </div>
      <ul class="drawer__list">
        ${nav.map((item) => html`<li>
          <a class="drawer__link" href="${item.href}">${item.label}</a>
          ${item.children
            ? html`<ul class="drawer__sublist">
                ${item.children.map((child) => html`<li>
                  <a class="drawer__sublink" href="${child.href}">${child.label}</a>
                </li>`)}
              </ul>`
            : ""}
        </li>`)}
      </ul>
      <div class="drawer__foot">
        ${currency
          ? html`<div class="drawer__currency">
              ${currencySwitcher({ ...currency, id: "currency-menu-drawer" })}
            </div>`
          : ""}
        <a class="btn btn--block" href="/cards">Design a card</a>
      </div>
    </nav>
  </div>`;
}

function footer({ content }) {
  const year = new Date().getFullYear();
  return html`<footer class="footer on-invert">
    <div class="wrap">
      <div class="footer__grid">
        <div>
          <p class="footer__mission">${content.mission}</p>
        </div>

        ${content.columns.map((col) => html`<div>
          <h2 class="footer__heading">${col.heading}</h2>
          <ul class="footer__list">
            ${col.links.map((l) => html`<li><a href="${l.href}">${l.label}</a></li>`)}
          </ul>
        </div>`)}

        <div>
          <h2 class="footer__heading">${content.subscribe_heading}</h2>
          <form class="footer__subscribe" method="post" action="/api/newsletter">
            <label class="visually-hidden" for="footer-email">Email address</label>
            <input id="footer-email" name="email" type="email" required placeholder="Your email">
            <button type="submit">Subscribe</button>
          </form>
          <div class="footer__social">
            ${[["instagram", "Instagram"], ["tiktok", "TikTok"], ["x", "X"],
               ["whatsapp", "WhatsApp"]]
              .filter(([key]) => config.brand[key])
              .map(([key, label]) => html`<a href="${config.brand[key]}" aria-label="${label}"
                    rel="noopener" target="_blank">${icons[key]}</a>`)}
          </div>
        </div>
      </div>

      <div class="footer__base">
        <img class="footer__logo" src="/img/brand/logo-paper.svg"
             alt="${config.brand.name}" width="125" height="100" loading="lazy">
        <p>© ${year} ${config.brand.legalName}. All rights reserved.</p>
        <p>Nairobi, Kenya</p>
      </div>
    </div>
  </footer>`;
}

/**
 * Full document. `overHero` makes the header float transparently over a hero
 * image; pages without a hero get the solid header from the first paint.
 */
function layout({ title, description, body, nav, footerContent, overHero = false, canonical, state = {} }) {
  const fullTitle = title ? `${title} | ${config.brand.name}` : config.brand.name;
  return toString(html`<!doctype html>
<html lang="en"${overHero ? raw(' class="has-over-hero-header"') : ""}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${fullTitle}</title>
<meta name="description" content="${description || config.brand.tagline}">
${canonical ? html`<link rel="canonical" href="${canonical}">` : ""}
<meta property="og:title" content="${fullTitle}">
<meta property="og:description" content="${description || config.brand.tagline}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${config.brand.name}">
${canonical ? html`<meta property="og:url" content="${canonical}">` : ""}
<meta property="og:image" content="${config.siteOrigin}/img/brand/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="icon" href="/img/brand/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/img/brand/apple-touch-icon.png">
<meta name="theme-color" content="#111111">
<link rel="preconnect" href="/">
<link rel="preload" href="/fonts/oswald-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/cabin-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/fonts/fonts.css">
<link rel="stylesheet" href="/styles/tokens.css">
<link rel="stylesheet" href="/styles/base.css">
<link rel="stylesheet" href="/styles/sections.css">
<link rel="stylesheet" href="/styles/shop.css">
<link rel="stylesheet" href="/styles/checkout.css">
<link rel="stylesheet" href="/styles/work.css">
</head>
<body>
<a class="skip-link" href="#main">Skip to content</a>
<p class="announcement">${state.announcement || ""}</p>
${header({ nav, overHero, cartCount: state.cartCount || 0, currency: state.currency })}
<main id="main">${body}</main>
${footer({ content: footerContent })}
<script type="module" src="/js/main.js"></script>
</body>
</html>`);
}

module.exports = { layout, header, footer };
