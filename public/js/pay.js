/* ---------------------------------------------------------------------------
   On-site payment. Opens Paystack's popup for the transaction the server
   already initialised (resumeTransaction with its access code), so the amount
   and reference cannot be changed here. On success the browser goes to the
   return URL, where the server verifies with Paystack before anything is
   marked paid; the popup's own word is never trusted for that.
   --------------------------------------------------------------------------- */

const boot = JSON.parse(document.getElementById("pay-boot").textContent);
const status = document.querySelector("[data-pay-status]");
const openBtn = document.querySelector("[data-pay-open]");
const hosted = document.querySelector("[data-pay-hosted]");

let opened = false;

function say(text) { if (status) status.textContent = text; }

function fallback(reason) {
  say(reason);
  if (hosted) hosted.hidden = false;
}

function open() {
  if (!window.PaystackPop) { fallback("The payment form could not load here."); return; }
  if (!boot.accessCode) { fallback("This payment can't be opened on the page."); return; }
  try {
    const pop = new window.PaystackPop();
    pop.resumeTransaction(boot.accessCode, {
      onSuccess: () => {
        say("Payment received. Confirming your order…");
        window.location.assign(boot.returnUrl);
      },
      onCancel: () => {
        say("Payment form closed. Nothing was charged.");
        if (hosted) hosted.hidden = false;
      },
      onError: (err) => {
        fallback(`Something went wrong opening the form${err && err.message ? `: ${err.message}` : ""}.`);
      },
    });
    opened = true;
    say("Complete the payment in the form.");
  } catch (err) {
    fallback("The payment form could not open here.");
  }
}

openBtn?.addEventListener("click", open);

// Open as soon as the inline script is ready; give up gracefully if it never is.
let tries = 0;
const wait = setInterval(() => {
  if (window.PaystackPop) { clearInterval(wait); if (!opened) open(); return; }
  if (++tries > 40) { clearInterval(wait); fallback("The payment form is taking too long to load."); }
}, 250);
