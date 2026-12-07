/* Storefront behaviour. Every module degrades to working markup without JS. */

/* --- Scroll reveal -------------------------------------------------------- */

function initReveal() {
  const targets = [...document.querySelectorAll("[data-reveal]")];
  if (!targets.length) return;

  if (!("IntersectionObserver" in window)) return;

  // Take responsibility for visibility only now that we know we can restore it.
  document.documentElement.classList.add("reveal-ready");

  const pending = new Set(targets);

  const reveal = (el) => {
    el.classList.add("is-revealed");
    pending.delete(el);
    io.unobserve(el);
    if (!pending.size) window.removeEventListener("scroll", onScroll);
  };

  // threshold stays 0: the negative bottom margin is already the "reveal a bit
  // after it enters" rule and pairing it with a ratio threshold double-gates
  // short sections near the fold so they never reveal at all.
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) reveal(entry.target);
      }
    },
    { rootMargin: "0px 0px -8% 0px", threshold: 0 }
  );
  targets.forEach((el) => io.observe(el));

  // A section can be skipped entirely — restored scroll position, a #hash jump,
  // or a fast fling. The observer reports only *changes* in intersection, so an
  // element that goes from below the viewport to above it without ever
  // intersecting is never reported and would stay invisible for good. Sweep for
  // those on scroll instead of trusting the observer alone.
  let queued = false;
  function onScroll() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      for (const el of [...pending]) {
        if (el.getBoundingClientRect().bottom < 0) reveal(el);
      }
    });
  }
  window.addEventListener("scroll", onScroll, { passive: true });
}

/* --- Header ---------------------------------------------------------------
   The header floats transparently over the hero and turns solid once the page
   scrolls past it. A sentinel avoids a scroll listener firing on every frame.
   ------------------------------------------------------------------------- */

function initHeader() {
  const header = document.querySelector("[data-header]");
  if (!header || !header.classList.contains("header--over-hero")) return;

  const sentinel = document.createElement("div");
  sentinel.setAttribute("aria-hidden", "true");
  sentinel.style.cssText = "position:absolute;top:0;height:1px;width:1px;";
  document.body.prepend(sentinel);

  if (!("IntersectionObserver" in window)) {
    header.classList.add("is-stuck");
    return;
  }
  new IntersectionObserver(
    ([entry]) => header.classList.toggle("is-stuck", !entry.isIntersecting),
    { threshold: 0 }
  ).observe(sentinel);
}

/* --- Carousels ------------------------------------------------------------ */

function initCarousels() {
  for (const rail of document.querySelectorAll("[data-carousel]")) {
    const id = rail.id;
    const prev = document.querySelector(`[data-carousel-prev="${id}"]`);
    const next = document.querySelector(`[data-carousel-next="${id}"]`);
    if (!prev || !next) continue;

    // Scroll by whole cards, so a card never ends up half-shown after a click.
    const step = () => {
      const first = rail.firstElementChild;
      if (!first) return rail.clientWidth;
      const gap = parseFloat(getComputedStyle(rail).columnGap) || 0;
      const card = first.getBoundingClientRect().width + gap;
      return Math.max(card, Math.floor(rail.clientWidth / card) * card);
    };

    const update = () => {
      const max = rail.scrollWidth - rail.clientWidth;
      prev.disabled = rail.scrollLeft <= 1;
      next.disabled = rail.scrollLeft >= max - 1;
    };

    prev.addEventListener("click", () => rail.scrollBy({ left: -step() }));
    next.addEventListener("click", () => rail.scrollBy({ left: step() }));
    rail.addEventListener("scroll", update, { passive: true });
    new ResizeObserver(update).observe(rail);
    update();
  }
}

/* --- FAQ accordion -------------------------------------------------------- */

function initFaq() {
  for (const btn of document.querySelectorAll("[data-faq-toggle]")) {
    btn.addEventListener("click", () => {
      const panel = document.getElementById(btn.getAttribute("aria-controls"));
      const open = btn.getAttribute("aria-expanded") === "true";
      btn.setAttribute("aria-expanded", String(!open));
      if (panel) panel.dataset.open = String(!open);
    });
  }
}

/* --- Countdown -----------------------------------------------------------
   Counts down to today's order cut-off in Nairobi (UTC+3), rolling to the next
   day once it passes. The hour is computed in EAT explicitly so the clock is
   correct regardless of the viewer's own timezone.
   ------------------------------------------------------------------------- */

const EAT_OFFSET_MS = 3 * 60 * 60 * 1000;

function nextCutoff(deadlineHour, now = Date.now()) {
  const eatNow = new Date(now + EAT_OFFSET_MS);
  const cutoff = Date.UTC(
    eatNow.getUTCFullYear(), eatNow.getUTCMonth(), eatNow.getUTCDate(),
    deadlineHour, 0, 0
  ) - EAT_OFFSET_MS;
  return cutoff > now ? cutoff : cutoff + 24 * 60 * 60 * 1000;
}

function initCountdown() {
  const host = document.querySelector("[data-countdown-deadline]");
  const clock = document.querySelector("[data-countdown]");
  if (!host || !clock) return;

  const hour = Number(host.dataset.countdownDeadline);
  if (!Number.isFinite(hour)) return;

  const units = {
    days: clock.querySelector('[data-unit="days"]'),
    hours: clock.querySelector('[data-unit="hours"]'),
    minutes: clock.querySelector('[data-unit="minutes"]'),
    seconds: clock.querySelector('[data-unit="seconds"]'),
  };

  const pad = (n) => String(n).padStart(2, "0");

  const tick = () => {
    const left = Math.max(0, nextCutoff(hour) - Date.now());
    const s = Math.floor(left / 1000);
    units.days.textContent = pad(Math.floor(s / 86400));
    units.hours.textContent = pad(Math.floor(s / 3600) % 24);
    units.minutes.textContent = pad(Math.floor(s / 60) % 60);
    units.seconds.textContent = pad(s % 60);
  };

  tick();
  setInterval(tick, 1000);
}

/* --- Mobile drawer -------------------------------------------------------
   Opens the off-canvas menu, traps focus inside it while open and restores
   focus to the trigger on close. Escape and the scrim both close it.
   ------------------------------------------------------------------------- */

function initDrawer() {
  const drawer = document.querySelector("[data-drawer]");
  const trigger = document.querySelector("[data-menu-open]");
  if (!drawer || !trigger) return;

  const panel = drawer.querySelector(".drawer__panel");
  const FOCUSABLE = 'a[href], button:not([disabled]), input, [tabindex]:not([tabindex="-1"])';

  const open = () => {
    drawer.hidden = false;
    // Let the element paint hidden-to-visible before transitioning it in.
    requestAnimationFrame(() => drawer.classList.add("is-open"));
    document.body.classList.add("is-drawer-open");
    trigger.setAttribute("aria-expanded", "true");
    panel.querySelector(FOCUSABLE)?.focus();
  };

  const close = () => {
    drawer.classList.remove("is-open");
    document.body.classList.remove("is-drawer-open");
    trigger.setAttribute("aria-expanded", "false");
    trigger.focus();
    const done = () => { drawer.hidden = true; };
    // Wait out the slide-out, but never leave it visible if the event is missed.
    panel.addEventListener("transitionend", done, { once: true });
    setTimeout(done, 400);
  };

  trigger.addEventListener("click", open);
  for (const el of drawer.querySelectorAll("[data-drawer-close]")) {
    el.addEventListener("click", close);
  }

  drawer.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { close(); return; }
    if (e.key !== "Tab") return;
    const items = [...panel.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });

  // A resize into desktop layout hides the drawer; don't leave the body locked.
  window.addEventListener("resize", () => {
    if (!drawer.hidden && getComputedStyle(drawer).display === "none") {
      drawer.hidden = true;
      drawer.classList.remove("is-open");
      document.body.classList.remove("is-drawer-open");
      trigger.setAttribute("aria-expanded", "false");
    }
  });
}

/* --- Product variant price ------------------------------------------------
   Reflects the selected variant's price in the headline. The price rendered
   server-side is already correct for the default selection and for the current
   currency, so this only mirrors a choice the visitor makes — it never computes
   or formats money on the client.
   ------------------------------------------------------------------------- */

function initVariantPrice() {
  const out = document.querySelector("[data-pdp-price]");
  const radios = document.querySelectorAll('.pdp__variants input[name="variant"]');
  if (!out || !radios.length) return;

  for (const radio of radios) {
    radio.addEventListener("change", () => {
      if (radio.checked && radio.dataset.price) out.textContent = radio.dataset.price;
    });
  }
}

/* --- Checkout re-quote ----------------------------------------------------
   The delivery zone and the postal destination decide the shipping fee, and
   the fee is priced on the server. Without JS the customer presses "Update
   total"; with it, changing either select submits the same request. The button
   is hidden rather than removed so it still exists for anyone who gets here
   with a keyboard mid-change.
   ------------------------------------------------------------------------- */

function initCheckoutQuote() {
  const form = document.querySelector("form.ck");
  if (!form) return;

  const button = form.querySelector("[data-requote]");
  if (!button) return;
  button.hidden = true;

  const watched = ["delivery_zone", "post_country"];
  for (const name of watched) {
    const select = form.elements[name];
    if (!select) continue;
    select.addEventListener("change", () => {
      // Submit through the button so the request carries intent=quote. A bare
      // form.submit() would send no intent at all and the server would treat
      // it as an attempt to pay.
      button.hidden = false;
      button.click();
      button.hidden = true;
    });
  }
}

/* --- Newsletter -------------------------------------------------------------
   Both sign-up forms answer in place. Without JavaScript they post normally
   and the server returns a page, so this is only the nicer of two paths.
   ------------------------------------------------------------------------- */

function initNewsletter() {
  const forms = document.querySelectorAll('form[action="/api/newsletter"]');
  for (const form of forms) {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const button = form.querySelector('button[type="submit"]');
      let status = form.parentElement.querySelector(".newsletter__status");
      if (!status) {
        status = document.createElement("p");
        status.className = "newsletter__status";
        status.setAttribute("role", "status");
        form.after(status);
      }
      button.disabled = true;
      try {
        const res = await fetch(form.action, {
          method: "POST",
          headers: { Accept: "application/json" },
          body: new URLSearchParams(new FormData(form)),
        });
        const data = await res.json();
        status.textContent = data.message;
        status.classList.toggle("is-bad", !data.ok);
        if (data.ok) form.reset();
      } catch {
        // Let the browser try the plain post: it shows the server's own page.
        form.submit();
        return;
      } finally {
        button.disabled = false;
      }
    });
  }
}

/* --- Christmas planner ----------------------------------------------------
   The form works as a plain GET without this. Here we add the +/- steppers,
   keep the running total and drop the zero rows from the submitted URL.
   ------------------------------------------------------------------------- */

function initXmasPlan() {
  const form = document.querySelector("[data-xmas-plan]");
  if (!form) return;
  const { sym, dec, gap } = form.dataset;
  const decimals = Number(dec) || 0;
  const out = form.querySelector("[data-plan-total]");
  const inputs = [...form.querySelectorAll("input[data-minor]")];
  const fmt = (minor) => sym + gap + (minor / 10 ** decimals).toLocaleString("en", {
    minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  const qty = (input) => Math.min(99, Math.max(0, parseInt(input.value, 10) || 0));

  function update() {
    let total = 0;
    for (const input of inputs) {
      const n = qty(input);
      total += n * Number(input.dataset.minor);
      input.closest(".xmas-plan__row").classList.toggle("is-chosen", n > 0);
    }
    out.textContent = fmt(total);
  }

  for (const btn of form.querySelectorAll("[data-step]")) {
    btn.hidden = false;
    btn.addEventListener("click", () => {
      const input = btn.parentElement.querySelector("input");
      input.value = Math.min(99, Math.max(0, qty(input) + Number(btn.dataset.step)));
      update();
    });
  }
  form.addEventListener("input", update);
  form.addEventListener("submit", () => {
    for (const input of inputs) if (!qty(input)) input.disabled = true;
  });
  // Back from the form page: the browser restores the numbers and the
  // disabled flags, so put both right.
  window.addEventListener("pageshow", () => { for (const i of inputs) i.disabled = false; update(); });
  update();
}

/* --- Catalogue filter -------------------------------------------------------
   The chips are links to each price section. With the script they filter in
   place instead, and the hash keeps the choice shareable.
   ------------------------------------------------------------------------- */

function initCatalogueFilter() {
  const nav = document.querySelector("[data-cat-filter]");
  if (!nav) return;
  const chips = [...nav.querySelectorAll("[data-filter]")];
  const bands = [...document.querySelectorAll("[data-cat-band]")];

  function apply(slug, scroll) {
    const known = slug === "all" || bands.some((b) => b.dataset.catBand === slug);
    if (!known) slug = "all";
    for (const c of chips) c.setAttribute("aria-current", String(c.dataset.filter === slug));
    for (const b of bands) b.classList.toggle("is-filtered-out", slug !== "all" && b.dataset.catBand !== slug);
    if (scroll) nav.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  for (const chip of chips) {
    chip.addEventListener("click", (e) => {
      e.preventDefault();
      const slug = chip.dataset.filter;
      history.replaceState(null, "", slug === "all" ? location.pathname : `#${slug}`);
      apply(slug, true);
    });
  }
  apply(location.hash.slice(1) || "all", false);
}

/* --- Boot ----------------------------------------------------------------- */

initReveal();
initHeader();
initDrawer();
initCarousels();
initFaq();
initCountdown();
initVariantPrice();
initCheckoutQuote();
initNewsletter();
initXmasPlan();
initCatalogueFilter();

export { nextCutoff };
