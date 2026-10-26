"use strict";

/**
 * Resend's HTTP API (https://resend.com/docs/api-reference/emails/send-email).
 *
 * Used in place of SMTP once RESEND_API_KEY is set. Plain fetch, no SDK: one
 * POST is the whole integration and the queue already does the retrying.
 *
 * Two things learned on another site that sends through Resend:
 *  - api.resend.com sits behind Cloudflare, which answers 403 "error code:
 *    1010" to some default client User-Agents. We always send our own.
 *  - The Idempotency-Key header dedupes a send for 24 hours, so a job retried
 *    after a timeout does not mail the same person twice.
 */

const ENDPOINT = "https://api.resend.com/emails";
const KEY_RE = /^re_[A-Za-z0-9_]{16,}$/;

function addressString(a) {
  if (typeof a === "string") return a;
  // Quote the display name; Resend parses "Name <addr>" like a mail header.
  return a.name ? `"${String(a.name).replace(/["\\]/g, "")}" <${a.email}>` : a.email;
}

async function sendMail({ apiKey, from, to, subject, text, html, attachments = [],
                          replyTo = null, headers = {}, idempotencyKey = null,
                          timeoutMs = 20_000 }) {
  const body = {
    from: addressString(from),
    to: [].concat(to).map(addressString),
    subject,
    text: text || undefined,
    html: html || undefined,
    reply_to: replyTo ? addressString(replyTo) : undefined,
    headers: Object.keys(headers).length ? headers : undefined,
    attachments: attachments.length
      ? attachments.map((a) => ({
        filename: a.filename,
        content: Buffer.from(a.content).toString("base64"),
        content_type: a.type || undefined,
        // An inline image is referenced from the HTML as cid:<id>.
        content_id: a.inline && a.cid ? a.cid : undefined,
      }))
      : undefined,
  };

  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "User-Agent": "florence-site/1.0 (+https://7lorence.com)",
      ...(idempotencyKey ? { "Idempotency-Key": String(idempotencyKey).slice(0, 256) } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });

  const raw = await res.text();
  let data = null;
  try { data = JSON.parse(raw); } catch { /* Cloudflare answers in plain text */ }

  if (!res.ok) {
    const detail = data && data.message ? data.message : raw.slice(0, 200);
    throw new Error(`resend ${res.status}: ${detail}`);
  }
  return { id: data && data.id ? data.id : null };
}

module.exports = { sendMail, KEY_RE };
