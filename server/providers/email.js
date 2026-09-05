"use strict";

const fs = require("node:fs");
const path = require("node:path");

const { config } = require("../config");
const smtp = require("./smtp");

/**
 * Sending mail.
 *
 * Same shape as the payment provider, and for the same reason: the client has
 * not given us SMTP credentials yet, and a module that pretends to be
 * configured when it is not will report an outage on the day it is first used
 * for real. So the transport is chosen by whether the settings *parse*, not by
 * whether the variables are set — and until they are, mail is written to disk
 * as .eml files that open in any mail client.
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

  // A hostname, a sane port and a from-address that is actually an address.
  const hostOk = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(host);
  const portOk = Number.isInteger(port) && port > 0 && port < 65536;
  const fromOk = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(from);
  // Credentials are optional (a local relay may need none) but half a pair is
  // a mistake, not a choice.
  const authOk = (!user && !pass) || (user && pass);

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
async function send({ to, subject, text, html, attachments = [], replyTo = null, env = process.env }) {
  const cfg = readConfig(env);
  const raw = smtp.buildMessage({
    from: fromAddress(cfg),
    to,
    subject,
    text,
    html,
    attachments,
    replyTo,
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

module.exports = { name: "email", readConfig, send, MAILDIR };
