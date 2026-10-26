"use strict";

const fs = require("node:fs");
const path = require("node:path");

const { config } = require("../config");
const smtp = require("./smtp");
const resend = require("./resend");

/**
 * Sending mail.
 *
 * Same shape as the payment provider and for the same reason: the client has
 * not given us SMTP credentials yet and a module that pretends to be
 * configured when it is not will report an outage on the day it is first used
 * for real. So the transport is chosen by whether the settings *parse*, not by
 * whether the variables are set — and until they are, mail is written to disk
 * as .eml files that open in any mail client.
 *
 * Two real transports: Resend's HTTP API when RESEND_API_KEY is set, SMTP
 * otherwise. Resend wins when both are configured.
 *
 * That file transport is not a stub. It exercises the whole path: the same
 * templates, the same MIME builder, the same queue and retry. Only the last
 * hop differs.
 */

const MAILDIR = path.join(config.dataDir, "mail");

function readConfig(env = process.env) {
  const host = String(env.SMTP_HOST || "").trim();
  const port = Number(env.SMTP_PORT || 0);
  const user = String(env.SMTP_USER || "").trim();
  const pass = String(env.SMTP_PASS || "").trim();
  const from = String(env.MAIL_FROM || config.brand.email).trim();
  const resendKey = String(env.RESEND_API_KEY || "").trim();

  // A hostname, a sane port and a from-address that is actually an address.
  const hostOk = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(host);
  const portOk = Number.isInteger(port) && port > 0 && port < 65536;
  const fromOk = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(from);
  // Credentials are optional (a local relay may need none) but half a pair is
  // a mistake, not a choice.
  const authOk = (!user && !pass) || (user && pass);

  if (resendKey) {
    // Resend only sends from a domain verified in its dashboard, so the
    // brand's Gmail default cannot be the From. Insist on an explicit one.
    const resendReason = !resend.KEY_RE.test(resendKey)
      ? "RESEND_API_KEY does not look like a Resend key (re_...)"
      : !env.MAIL_FROM
        ? "RESEND_API_KEY is set but MAIL_FROM is not (use an address on the verified domain)"
        : !fromOk
          ? "MAIL_FROM is not an email address"
          : null;
    return {
      host: "", port: 0, user: "", pass: "", from, resendKey,
      secure: false,
      configured: resendReason === null,
      reason: resendReason,
      mode: resendReason === null ? "resend" : "file",
    };
  }

  const reason = !host && !port
    ? "no SMTP settings"
    : !hostOk
      ? "SMTP_HOST is not a hostname"
      : !portOk
        ? "SMTP_PORT is not a port number"
        : !authOk
          ? "SMTP_USER and SMTP_PASS must be set together"
          : !fromOk
            ? "MAIL_FROM is not an email address"
            : null;

  return {
    host, port, user, pass, from,
    // Port 465 is implicit TLS. Everything else negotiates STARTTLS.
    secure: port === 465,
    configured: reason === null,
    reason,
    mode: reason === null ? "smtp" : "file",
  };
}

const RESERVED = /@(([a-z0-9-]+\.)*example\.(com|net|org)|([a-z0-9-]+\.)*(test|invalid|example|localhost))$/i;

function isReservedAddress(address) {
  return RESERVED.test(String(address).trim());
}

function fromAddress(cfg) {
  return { name: config.brand.name, email: cfg.from };
}

function domainOf(cfg) {
  return cfg.from.split("@")[1] || "localhost";
}

/**
 * Send one message. Throws on failure so the queue can retry it — a caller
 * that swallowed the error would drop the mail silently, which is the one
 * outcome worse than a bounce.
 */
async function send({ to, subject, text, html, attachments = [], replyTo = null,
                      headers = {}, idempotencyKey = null, env = process.env }) {
  const cfg = readConfig(env);
  // Replies go to a mailbox someone reads. The sending domain has no inbox.
  const reply = replyTo || (cfg.from !== config.brand.email
    ? { name: config.brand.name, email: config.brand.email }
    : null);

  // Reserved test domains never leave the machine. The local database is full
  // of @example.com accounts and a bounce from one counts against the sending
  // domain's reputation like any other.
  const recipients = [].concat(to).map((t) => (typeof t === "string" ? t : t.email));
  if (cfg.configured && recipients.every(isReservedAddress)) {
    cfg.configured = false;
    cfg.reason = "test address";
  }

  if (cfg.configured && cfg.mode === "resend") {
    const result = await resend.sendMail({
      apiKey: cfg.resendKey,
      from: fromAddress(cfg),
      to, subject, text, html, attachments, headers, idempotencyKey,
      replyTo: reply,
    });
    return { transport: "resend", ...result };
  }

  const raw = smtp.buildMessage({
    from: fromAddress(cfg),
    to,
    subject,
    text,
    html,
    attachments,
    replyTo: reply,
    headers,
    domain: domainOf(cfg),
  });

  if (!cfg.configured) return writeToDisk({ to, subject, raw, reason: cfg.reason });

  const result = await smtp.sendMail({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    user: cfg.user,
    pass: cfg.pass,
    envelopeFrom: cfg.from,
    to: [].concat(to).map((t) => (typeof t === "string" ? t : t.email)),
    raw,
  });
  return { transport: "smtp", ...result };
}

/**
 * The file transport. Writes a complete .eml, so the message can be opened and
 * read exactly as a recipient would see it — including attachments — rather
 * than being summarised into a log line.
 */
function writeToDisk({ to, subject, raw, reason }) {
  fs.mkdirSync(MAILDIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const slug = String(subject).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48);
  const file = path.join(MAILDIR, `${stamp}-${slug || "message"}.eml`);
  fs.writeFileSync(file, raw);
  console.log(`[mail] not sent (${reason}); wrote ${path.relative(config.root, file)}`);
  return { transport: "file", accepted: true, file, reason };
}

module.exports = { name: "email", readConfig, send, isReservedAddress, MAILDIR };
