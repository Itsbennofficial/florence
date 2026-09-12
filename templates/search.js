"use strict";

const { html, raw } = require("../server/render");
const { image, productCard } = require("./components");
const { pageHead } = require("./shop");

/**
 * Search results, grouped by what they are. The form sits at the top on
 * every state so a miss is one keystroke from a second try, and an empty
 * query is the same page with nothing under it rather than an error.
 */
function searchForm(query) {
  return html`<form class="search-form" method="get" action="/search" role="search">
    <label class="visually-hidden" for="search-q">Search</label>
    <input class="field search-form__field" id="search-q" name="q" type="search"
           value="${query}" placeholder="Roses, birthday cards, wedding cakes…"
           autocomplete="off" autofocus>
    <button class="btn" type="submit">Search</button>
  </form>`;
}

const GROUP_TITLES = {
  "card-category": "Card occasions",
  product: "Flowers, cakes and more",
  card: "Cards",
  work: "Occasions and event work",
  page: "Information",
};

function group(g, currency) {
  const title = GROUP_TITLES[g.kind] || g.kind;
  let body;
  if (g.kind === "product" || g.kind === "card") {
    body = html`<div class="product-grid">${g.items.map((p) => productCard(p, currency))}</div>`;
  } else if (g.kind === "card-category") {
    body = html`<nav class="card-cats" aria-label="Card occasions">
      ${g.items.map((c) => html`<a href="/cards/${c.slug}">${c.title} (${c.count})</a>`)}
    </nav>`;
  } else if (g.kind === "work") {
    body = html`<ul class="case-strip">
      ${g.items.map((k) => html`<li>
        <a class="case-tile" href="/occasions/${k.slug}">
          <span class="case-tile__media">
            ${k.srcset ? image({ srcset: k.srcset, alt: "", sizes: "(min-width: 60rem) 33vw, 80vw" }) : ""}
          </span>
          <span class="case-tile__label">
            <span class="case-tile__name">${k.title}</span>
            <span class="case-tile__note">${k.kicker || k.lede}</span>
          </span>
        </a>
      </li>`)}
    </ul>`;
  } else {
    body = html`<ul class="search-pages">
      ${g.items.map((p) => html`<li>
        <a href="/pages/${p.slug}"><strong>${p.title}</strong><span>${p.subtitle || ""}</span></a>
      </li>`)}
    </ul>`;
  }
  return html`<section class="search-group" data-reveal>
    <h2 class="card-rail__title">${title}</h2>
    ${body}
  </section>`;
}

function searchPage({ result, currency, suggestions }) {
  const { query, groups, total } = result;
  return html`
  <section class="section section--tight">
    ${pageHead({
      title: "SEARCH",
      subtitle: query ? `${total ? total : "No"} ${total === 1 ? "result" : "results"} for “${query}”`
                      : "Flowers, cakes, cards, occasions — or anything on the site.",
      trail: [{ label: "Home", href: "/" }, { label: "Search" }],
    })}
    <div class="wrap">
      ${searchForm(query)}
      ${query && !total
        ? html`<p class="search-empty">Nothing matched that. Try a single word, or start from one of these:</p>`
        : ""}
      ${!total
        ? html`<nav class="card-cats" aria-label="Suggestions">
            ${suggestions.map((s) => html`<a href="${s.href}">${s.label}</a>`)}
          </nav>`
        : ""}
      ${groups.map((g) => group(g, currency))}
    </div>
  </section>`;
}

module.exports = { searchPage };
