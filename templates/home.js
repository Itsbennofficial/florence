"use strict";

const { html } = require("../server/render");
const { image, picture, carousel, productCard, faq, mediaPlaceholder } =
  require("./components");
const { reviewList, reviewForm, stars } = require("./content");

/** Muted, looping background clip. Below the fold, so nothing preloads. */
function clipVideo(clip) {
  if (!clip) return html``;
  return html`<video src="${clip.src}" poster="${clip.poster}" title="${clip.title}"
    autoplay muted loop playsinline preload="none" disablepictureinpicture></video>`;
}

function home({ content, featured, seasonal = [], mustHaves = [], gallery, clips, hero, currency, cases = [],
                reviews = [], reviewSummary = { n: 0, avg: null }, reviewNotice = false,
                reviewer = { account: null, canReviewFreely: false } }) {
  const h = content.home;

  return html`
  <!-- 1. Hero: full-bleed image, text in the lower third, text-link CTA. -->
  <section class="hero">
    <div class="hero__media">
      ${picture({
        sources: [{ media: `(min-width: ${h.hero.image.wide_min_width})`, srcset: hero.wide }],
        fallback: hero.tall,
        alt: h.hero.image.alt,
        sizes: "100vw",
        loading: "eager",
        fetchpriority: "high",
      })}
    </div>
    <div class="wrap hero__content">
      <h1 class="hero__title">${h.hero.title}</h1>
      <p class="hero__sub">${h.hero.subtitle}</p>
      <a class="btn-text" href="${h.hero.cta.href}">${h.hero.cta.label}</a>
    </div>
  </section>

  <!-- 2. Trusted by: the brands whose events Florence has dressed. -->
  <section class="section section--tight">
    <div class="wrap text-center" data-reveal>
      <h2 class="heading-2">${h.press.href ? html`<a class="press__title" href="${h.press.href}">${h.press.title}</a>` : h.press.title}</h2>
      <ul class="press__list press__list--logos">
        ${h.press.items.map((p) => html`<li class="press__item">
          ${p.href
            ? html`<a href="${p.href}" title="${p.name}"><img src="${p.src}" alt="${p.name}" width="${p.w}" height="${p.h}" loading="lazy"></a>`
            : html`<img src="${p.src}" alt="${p.name}" title="${p.name}" width="${p.w}" height="${p.h}" loading="lazy">`}
        </li>`)}
      </ul>
    </div>
  </section>

  <!-- 3. Value paragraph + two primary CTAs. -->
  <section class="section section--tight">
    <div class="wrap richtext" data-reveal>
      <p class="measure">${h.intro.body}</p>
      <div class="btn-row btn-row--center">
        ${h.intro.ctas.map((c) => html`<a class="btn" href="${c.href}">${c.label}</a>`)}
      </div>
    </div>
  </section>

  ${seasonal.length ? html`<!-- 3b. The season's edit, while it lasts (site.json home.hero.season). -->
  <section class="section section--tight xmas-home">
    <div class="wrap">
      ${carousel({
        id: "rail-christmas",
        label: "The Christmas Edit",
        href: "/christmas",
        items: seasonal.map((p) => productCard(p, currency)),
      })}
    </div>
  </section>` : ""}

  <!-- 4. Product carousel: the last card is clipped by the right edge. -->
  <section class="section section--tight">
    <div class="wrap">
      ${carousel({
        id: "rail-featured",
        label: h.featured.label,
        href: h.featured.href,
        items: featured.map((p) => productCard(p, currency)),
      })}
    </div>
  </section>

  <!-- 5. Countdown strip. -->
  <section class="section--invert on-invert" data-countdown-deadline="${content.delivery.cutoff_hour}">
    <div class="wrap countdown">
      <p class="countdown__title">${h.countdown.title}</p>
      <div class="countdown__clock" data-countdown aria-live="off">
        ${["Days", "Hours", "Minutes", "Seconds"].map((unit) => html`<div class="countdown__unit">
          <span class="countdown__num" data-unit="${unit.toLowerCase()}">--</span>
          <span class="countdown__unit-label">${unit}</span>
        </div>`)}
      </div>
      <p class="countdown__unit-label">${h.countdown.note}</p>
      <a class="btn btn--outline" href="${h.countdown.cta.href}">${h.countdown.cta.label}</a>
    </div>
  </section>

  <!-- 6. Video with text. -->
  <section class="section">
    <div class="wrap split" data-reveal>
      <div class="split__body">
        <h2>${h.why.title}</h2>
        <ul class="split__points">
          ${h.why.points.map((p) => html`<li>${p}</li>`)}
        </ul>
        <a class="btn" href="${h.why.cta.href}">${h.why.cta.label}</a>
      </div>
      <div class="split__media">${clipVideo(clips.get(h.why.video))}</div>
    </div>
  </section>

  <!-- 7. Must haves: five named products, with prices. -->
  <section class="section section--tight">
    <div class="wrap richtext" data-reveal>
      <h2>${h.must_haves.title}</h2>
      <p class="measure richtext__body">${h.must_haves.body}</p>
    </div>
    <div class="wrap">
      <div class="must-haves" data-reveal>
        ${mustHaves.map((p) => productCard(p, currency))}
      </div>
    </div>
  </section>

  <!-- 8. UGC gallery, bleeding both edges. -->
  <section class="section section--tight">
    <div class="wrap">
      ${carousel({
        id: "rail-gallery",
        label: h.gallery.label,
        href: h.gallery.href,
        bleed: true,
        items: gallery.slice(0, 14).map((g) => html`<div class="tile">
          ${image({ srcset: g.srcset, alt: "", sizes: "(max-width: 48rem) 72vw, 21rem" })}
        </div>`),
      })}
    </div>
  </section>

  <!-- 9. Events credibility block. -->
  <section class="section">
    <div class="wrap split split--media-first" data-reveal>
      <div class="split__body">
        <h2>${h.events.title}</h2>
        <p class="lede"><strong>${h.events.kicker}</strong></p>
        <p>${h.events.body}</p>
        <p><strong>${h.events.close}</strong></p>
        <a class="btn" href="${h.events.cta.href}">${h.events.cta.label}</a>
      </div>
      <div class="split__media">${clipVideo(clips.get(h.events.video))}</div>
    </div>
  </section>

  <!-- 9b. Case carousel: named jobs, with the name over the picture. This is
       the one section of the reference layout that had nothing to put in it
       until the event photography arrived. -->
  ${cases.length
    ? html`<section class="section section--tight section--flush-top">
        <div class="wrap">
        ${carousel({
          id: "cases",
          label: "Recent work",
          href: "/work-with-us/partnerships",
          bleed: true,
          cardWidth: "clamp(16rem, 24vw, 22rem)",
          items: cases.map((c) => html`<a class="case-tile" href="${c.href}">
            <span class="case-tile__media">
              ${c.hero
                ? image({ srcset: c.hero.srcset, alt: "", sizes: "(min-width: 60rem) 30vw, 80vw",
                          width: c.hero.width, height: c.hero.height })
                : mediaPlaceholder(c.title)}
            </span>
            <span class="case-tile__label">
              <span class="case-tile__name">${c.title}</span>
              <span class="case-tile__note">${c.kicker}</span>
            </span>
          </a>`),
        })}
        </div>
      </section>`
    : ""}

  <!-- 10. FAQ. -->
  <section class="section section--tight">
    <div class="wrap">${faq(h.faq)}</div>
  </section>

  <!-- 11. Newsletter band. -->
  <section class="section section--tight section--alt">
    <div class="wrap newsletter" data-reveal>
      <div>
        <h2>${h.newsletter.title}</h2>
        <p class="lede"><strong>${h.newsletter.kicker}</strong></p>
        <p>${h.newsletter.body}</p>
      </div>
      <div>
        <form class="newsletter__form" method="post" action="/api/newsletter">
          <label class="visually-hidden" for="nl-email">Email address</label>
          <input class="field" id="nl-email" name="email" type="email" required placeholder="Your email">
          <input type="hidden" name="source" value="home">
          <div class="visually-hidden" aria-hidden="true">
            <label for="nl-company">Company</label>
            <input id="nl-company" name="company" type="text" tabindex="-1" autocomplete="off">
          </div>
          <button class="btn" type="submit">Sign up</button>
        </form>
        <p class="newsletter__note">By signing up you agree to receive our emails. Unsubscribe any time.</p>
      </div>
    </div>
  </section>

  <!-- 12. Reviews. The page ends on other people's words, not ours. -->
  <section class="section section--tight" id="reviews">
    <div class="wrap">
      <div class="reviews-head" data-reveal>
        <h2 class="heading-2">${h.reviews.title}</h2>
        ${reviewSummary.n
          ? html`<p class="reviews-head__summary">${stars(Math.round(reviewSummary.avg))}
              <span>${reviewSummary.avg} out of 5 from ${reviewSummary.n} ${reviewSummary.n === 1 ? "review" : "reviews"}</span>
              <a class="btn-text" href="/reviews">Read them all</a></p>`
          : html`<p class="reviews-head__summary">${h.reviews.body}</p>`}
      </div>
      ${reviewNotice
        ? html`<p class="notice" role="status">Thank you. Your review is with us and will appear once someone has read it.</p>`
        : ""}
      ${reviewList(reviews)}
      <details class="review-toggle">
        <summary class="btn">${h.reviews.cta}</summary>
        <div class="review-toggle__body">
          ${reviewForm({ values: { name: "", location: "", ordered: "", rating: 0, body: "",
                                   email: reviewer.account ? reviewer.account.email : "", order: "" },
                         errors: {}, back: "home", signedIn: reviewer.canReviewFreely })}
        </div>
      </details>
    </div>
  </section>`;
}

module.exports = { home };
