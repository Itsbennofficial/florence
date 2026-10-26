"use strict";

const { html, raw } = require("../server/render");
const { image, productCard, icons, mediaPlaceholder } = require("./components");
const { format, CURRENCIES, settlementFor } = require("../server/money");

/* --- Shared pieces -------------------------------------------------------- */

function breadcrumbs(trail) {
  return html`<nav class="crumbs" aria-label="Breadcrumb">
    <ol>
      ${trail.map((c, i) => html`<li>
        ${c.href && i < trail.length - 1
          ? html`<a href="${c.href}">${c.label}</a>`
          : html`<span aria-current="page">${c.label}</span>`}
      </li>`)}
    </ol>
  </nav>`;
}

function pageHead({ title, subtitle, trail }) {
  return html`<div class="wrap page-head">
    ${trail ? breadcrumbs(trail) : ""}
    <h1>${title}</h1>
    ${subtitle ? html`<p class="lede">${subtitle}</p>` : ""}
  </div>`;
}

/* --- Collection index ----------------------------------------------------- */

/**
 * Shop all. Every flower on one page, priced, grouped by the collection it
 * belongs to; the collections that are not flowers (cakes, cards, stays) sit
 * underneath as tiles, since they have their own pages and their own ways of
 * being bought.
 */
function collectionsIndex({ flowerGroups, others, currency }) {
  const count = flowerGroups.reduce((n, g) => n + g.products.length, 0);
  return html`
  <section class="section section--tight">
    ${pageHead({ title: "SHOP ALL",
                 subtitle: `All ${count} of our flower arrangements, with prices. Delivered across Nairobi.`,
                 trail: [{ label: "Home", href: "/" }, { label: "Shop all" }] })}
    <div class="wrap shop-all">
      ${flowerGroups.map((g) => html`<div class="shop-all__group" data-reveal>
        <div class="shop-all__head">
          <h2 class="heading-2">${g.title}</h2>
          <a class="btn-text" href="/collections/${g.slug}">View collection</a>
        </div>
        ${g.subtitle ? html`<p class="shop-all__sub">${g.subtitle}</p>` : ""}
        <div class="product-grid">
          ${g.products.map((p) => productCard(p, currency))}
        </div>
      </div>`)}
    </div>
  </section>

  ${others.length
    ? html`<section class="section section--tight section--alt">
        <div class="wrap">
          <h2 class="heading-2 shop-all__more">More from Florence</h2>
          <ul class="collection-grid" data-reveal>
            ${others.map((c) => html`<li>
              <a class="collection-card" href="/collections/${c.slug}">
                <div class="collection-card__media">
                  ${c.srcset
                    ? image({ srcset: c.srcset, alt: "",
                              sizes: "(max-width: 48rem) 92vw, (max-width: 72rem) 45vw, 30rem" })
                    : mediaPlaceholder(c.title)}
                  <div class="collection-card__body">
                    <h3 class="collection-card__title">${c.title}</h3>
                    <p class="collection-card__meta">
                      ${c.product_count} ${c.product_count === 1 ? "item" : "items"}
                      ${c.from_minor !== null ? raw(` &middot; from ${format(c.from_minor, currency)}`) : ""}
                    </p>
                  </div>
                </div>
              </a>
            </li>`)}
          </ul>
        </div>
      </section>`
    : ""}`;
}

/* --- Collection ----------------------------------------------------------- */

function collection({ collection: c, products, currency, related = null }) {
  return html`
  <section class="section section--tight">
    ${pageHead({
      title: c.title.toUpperCase(),
      subtitle: c.subtitle,
      trail: [{ label: "Home", href: "/" }, { label: "Shop all", href: "/collections" },
              { label: c.title }],
    })}
    <div class="wrap">
      ${products.length
        ? html`<div class="product-grid" data-reveal>
            ${products.map((p) => productCard(p, currency))}
          </div>`
        : html`<p class="measure">Nothing in this collection just yet.</p>`}
    </div>
  </section>
  ${related ? relatedWork(related) : ""}`;
}

/**
 * A pointer from a collection to the bespoke work behind it.
 *
 * Someone browsing cakes is a plausible wedding-cake enquiry, but the shop
 * cannot sell them one — it is quoted. Rather than leave that a dead end, the
 * collection says where the made-to-order version lives.
 */
function relatedWork(work) {
  return html`
  <section class="section section--tight section--alt">
    <div class="wrap work-crosslink" data-reveal>
      <div>
        <span class="work-crosslink__kicker">${work.kicker}</span>
        <h2>${work.title}</h2>
        <p class="measure">${work.lede}</p>
        <a class="btn-text" href="/occasions/${work.slug}">See the work</a>
      </div>
      ${work.hero
        ? html`<a class="work-crosslink__media" href="/occasions/${work.slug}"
                  tabindex="-1" aria-hidden="true">
            ${image({ srcset: work.hero.srcset, alt: "",
                      sizes: "(min-width: 52rem) 30vw, 100vw",
                      width: work.hero.width, height: work.hero.height })}
          </a>`
        : ""}
    </div>
  </section>`;
}

/* --- Product -------------------------------------------------------------- */

function product({ product: p, related, currency, content, cardTemplate = null }) {
  const priced = p.variants.filter((v) => v.amount_minor !== null);
  const settle = settlementFor(currency);
  const isStay = p.kind === "stay";
  const isCard = p.kind === "card" && !!cardTemplate;

  return html`
  <section class="section section--tight">
    <div class="wrap">
      ${breadcrumbs([
        { label: "Home", href: "/" },
        { label: "Shop all", href: "/collections" },
        { label: p.collection_title, href: `/collections/${p.collection}` },
        { label: p.title },
      ])}

      <div class="pdp">
        <div class="pdp__media">
          ${isCard && !p.images.length
            ? html`<div class="pdp__shot pdp__shot--card">
                <div class="card-tile__paper"
                     style="${raw(`aspect-ratio:${cardTemplate.width_mm} / ${cardTemplate.height_mm}`)}">
                  <span class="card-tile__occasion">${cardTemplate.occasion}</span>
                  <span class="card-tile__title">${cardTemplate.title}</span>
                  <span class="card-tile__rule"></span>
                  <span class="card-tile__hint">Your design goes here</span>
                </div>
              </div>`
            : ""}
          ${p.images.map((img, i) => html`<div class="pdp__shot">
            ${image({
              srcset: img.srcset,
              alt: img.alt,
              width: img.width,
              height: img.height,
              sizes: "(max-width: 60rem) 100vw, 45rem",
              loading: i === 0 ? "eager" : "lazy",
              fetchpriority: i === 0 ? "high" : undefined,
            })}
          </div>`)}
        </div>

        <div class="pdp__info">
          <p class="pdp__tag label">${p.tag}</p>
          <h1 class="pdp__title">${p.title}</h1>
          ${isCard
            ? html`<p class="pdp__free">Free to design</p>
                   <p class="pdp__price pdp__price--card">Printed and posted from
                     <span data-pdp-price>${priced.length ? format(priced[0].amount_minor, currency) : "—"}</span>
                   </p>`
            : html`<p class="pdp__price" data-pdp-price>
                ${priced.length ? format(priced[0].amount_minor, currency) : "Price on request"}
              </p>`}
          ${p.description ? html`<p class="pdp__desc">${p.description}</p>` : ""}

          ${priced.length
            ? html`<form class="pdp__form" method="post" action="/cart/add">
                <input type="hidden" name="product" value="${p.slug}">
                <input type="hidden" name="next" value="/products/${p.slug}">

                <fieldset class="pdp__variants">
                  <legend class="label">${isStay ? "Choose a package" : "Choose a size"}</legend>
                  ${priced.map((v, i) => html`<label class="variant">
                    <input type="radio" name="variant" value="${v.slug}"
                           data-price="${format(v.amount_minor, currency)}"
                           ${i === 0 ? raw("checked") : ""} required>
                    <span class="variant__label">${v.label}</span>
                    <span class="variant__price">${format(v.amount_minor, currency)}</span>
                  </label>`)}
                </fieldset>

                ${isCard
                  ? html`<div class="pdp__actions pdp__actions--card">
                      <button class="btn pdp__submit" type="submit"
                              formaction="/cards/${cardTemplate.slug}/start"
                              formmethod="post">Personalise</button>
                      <button class="btn-text pdp__blank" type="submit"
                              name="blank" value="1">Leave it blank</button>
                    </div>`
                  : html`<div class="pdp__actions">
                      <label class="visually-hidden" for="pdp-qty">Quantity</label>
                      <input class="field pdp__qty" id="pdp-qty" name="qty" type="number"
                             value="1" min="1" max="25" step="1" inputmode="numeric">
                      <button class="btn pdp__submit" type="submit">
                        ${isStay ? "Add booking" : "Add to cart"}
                      </button>
                    </div>`}
              </form>

              <ul class="pdp__notes">
                ${isCard
                  ? html`<li>Designing is free. You pay only if you want it printed and posted.</li>
                         <li>${cardTemplate.pages.filter((pg) => pg.editable).length} pages
                           you can change: your words, your photos, stickers.</li>
                         <li>See exactly how it prints before you order it.</li>
                         <li>Send it on its own or tuck it in with flowers.</li>`
                  : isStay
                    ? html`<li>Styled and set up before you arrive.</li>
                           <li>Dates confirmed by our team after booking.</li>`
                    : html`<li>Same-day delivery in Nairobi on orders before
                             ${content.delivery.cutoff_label}.</li>
                           <li>Arranged to order — never pre-made.</li>
                           <li>Add a personalised card at checkout.</li>`}
              </ul>

              ${settle !== currency
                ? html`<p class="pdp__settle">
                    Shown in ${currency}. Card payments are charged in
                    ${settle} at checkout.
                  </p>`
                : ""}`
            : html`<p class="pdp__desc">This item isn't priced in ${currency} yet.
                <a class="btn-text" href="/collections">Browse the collections</a></p>`}
        </div>
      </div>
    </div>
  </section>

  ${related.length
    ? html`<section class="section section--tight">
        <div class="wrap">
          <div class="carousel" data-reveal>
            <div class="carousel__head">
              <a class="label carousel__label" href="/collections/${p.collection}">
                More from ${p.collection_title}
              </a>
              <div class="carousel__controls">
                <button class="carousel__btn" type="button" data-carousel-prev="rail-related"
                        aria-controls="rail-related" aria-label="Previous">${icons.arrowLeft}</button>
                <button class="carousel__btn" type="button" data-carousel-next="rail-related"
                        aria-controls="rail-related" aria-label="Next">${icons.arrowRight}</button>
              </div>
            </div>
            <div class="carousel__rail" id="rail-related" data-carousel>
              ${related.map((r) => productCard(r, currency))}
            </div>
          </div>
        </div>
      </section>`
    : ""}`;
}

/* --- Cart ----------------------------------------------------------------- */

function cart({ summary, currency, notice }) {
  const settle = settlementFor(currency);
  const empty = !summary.lines.length;

  return html`
  <section class="section section--tight">
    ${pageHead({ title: "YOUR CART", trail: [{ label: "Home", href: "/" }, { label: "Cart" }] })}
    <div class="wrap">
      ${notice ? html`<p class="notice" role="status">${notice}</p>` : ""}

      ${empty
        ? html`<div class="cart-empty">
            <p>Your cart is empty.</p>
            <a class="btn" href="/collections">Shop all</a>
          </div>`
        : html`<div class="cart">
            <ul class="cart__lines">
              ${summary.lines.map((l) => html`<li class="cart-line">
                <a class="cart-line__media" href="/products/${l.slug}">
                  ${l.srcset
                    ? image({ srcset: l.srcset, alt: l.alt, sizes: "8rem" })
                    : mediaPlaceholder(l.title)}
                </a>
                <div class="cart-line__body">
                  <a class="cart-line__title" href="/products/${l.slug}">${l.title}</a>
                  <p class="cart-line__variant">${l.variant_label}</p>
                  ${l.design_token
                    ? html`<p class="cart-line__design">
                        Your design
                        <a class="btn-text" href="/cards/${l.card_template}/design">Edit</a>
                      </p>`
                    : ""}
                  ${l.unpriceable
                    ? html`<p class="cart-line__warn">
                        Not priced in ${currency}. Switch currency or remove it to check out.
                      </p>`
                    : html`<p class="cart-line__unit">${format(l.unit_minor, currency)} each</p>`}
                </div>

                <form class="cart-line__qty" method="post" action="/cart/update">
                  <input type="hidden" name="line" value="${l.line_id}">
                  <label class="visually-hidden" for="qty-${l.line_id}">
                    Quantity for ${l.title}
                  </label>
                  <input class="field" id="qty-${l.line_id}" name="qty" type="number"
                         value="${l.qty}" min="0" max="25" step="1" inputmode="numeric">
                  <button class="btn-text" type="submit">Update</button>
                </form>

                <p class="cart-line__total">
                  ${l.line_minor !== null ? format(l.line_minor, currency) : "—"}
                </p>

                <form class="cart-line__remove" method="post" action="/cart/update">
                  <input type="hidden" name="line" value="${l.line_id}">
                  <input type="hidden" name="qty" value="0">
                  <button type="submit" aria-label="Remove ${l.title}">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19"/></svg>
                  </button>
                </form>
              </li>`)}
            </ul>

            <aside class="cart__summary">
              <h2 class="cart__summary-title">Summary</h2>
              <dl class="cart__totals">
                <dt>Subtotal</dt>
                <dd>${format(summary.subtotal_minor, currency)}</dd>
                <dt>Delivery</dt>
                <dd>Calculated at checkout</dd>
              </dl>
              ${summary.unpriceable
                ? html`<p class="cart-line__warn">
                    ${summary.unpriceable === 1
                      ? raw(`1 item isn&rsquo;t priced in ${currency}, so it&rsquo;s`)
                      : raw(`${summary.unpriceable} items aren&rsquo;t priced in ${currency}, so they&rsquo;re`)}
                    excluded from this subtotal.
                  </p>`
                : ""}
              ${settle !== currency
                ? html`<p class="pdp__settle">
                    Card payments are charged in ${settle}. You'll see the exact
                    ${settle} amount before paying.
                  </p>`
                : ""}
              <a class="btn btn--block" href="/checkout">Checkout</a>
              <a class="btn-text cart__continue" href="/collections">Continue shopping</a>
            </aside>
          </div>`}
    </div>
  </section>`;
}

module.exports = {
  collectionsIndex, collection, product, cart, breadcrumbs, pageHead, relatedWork,
};
