"use strict";

const net = require("node:net");
const tls = require("node:tls");
const crypto = require("node:crypto");
const os = require("node:os");

/**
 * A minimal SMTP client.
 *
 * Written rather than installed for the same reason as everything else here:
 * this box runs zero-dependency Node services and an outbound mail client is
 * a few hundred lines of a well-specified protocol. It does what Florence
 * needs and nothing more — one message per connection, AUTH PLAIN or LOGIN,
 * implicit TLS on 465 or STARTTLS elsewhere.
 *
 * What it deliberately does not do: pipelining, connection reuse, DSN, or
 * 8BITMIME negotiation. Bodies are base64 encoded, so 7-bit transport is
 * always safe.
 */

const CONNECT_TIMEOUT_MS = 20_000;
const COMMAND_TIMEOUT_MS = 30_000;

class SmtpError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "SmtpError";
    this.code = code;
  }
}

/**
 * Wraps a socket in a line-oriented request/response conversation.
 *
 * SMTP replies can span several lines — "250-STARTTLS" then "250 SIZE" — and
 * only the line whose fourth character is a space ends the reply. Reading one
 * line per command would leave the rest in the buffer and desynchronise every
 * command after it.
 */
class Conversation {
  constructor(socket) {
    this.socket = socket;
    this.buffer = "";
    this.pending = null;
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => this.onData(chunk));
    socket.on("error", (err) => this.fail(err));
    socket.on("close", () => this.fail(new SmtpError("connection closed", "closed")));
  }

  onData(chunk) {
    this.buffer += chunk;
    let idx;
    while ((idx = this.buffer.indexOf("\r\n")) >= 0) {
      const line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 2);
      this.onLine(line);
    }
  }

  onLine(line) {
    if (!this.pending) return;
    this.pending.lines.push(line);
    // A continuation line has a hyphen in position 4; a space ends the reply.
    if (line.length >= 4 && line[3] === "-") return;
    const done = this.pending;
    this.pending = null;
    clearTimeout(done.timer);
    const code = Number(line.slice(0, 3));
    if (!Number.isFinite(code)) {
      done.reject(new SmtpError(`unparseable reply: ${line}`, "protocol"));
      return;
    }
    done.resolve({ code, lines: done.lines });
  }

  fail(err) {
    const p = this.pending;
    this.pending = null;
    if (p) {
      clearTimeout(p.timer);
      p.reject(err instanceof SmtpError ? err : new SmtpError(err.message, "socket"));
    }
  }

  /** Send a command (or nothing, to just read the greeting) and await its reply. */
  send(command, expect = [250]) {
    return new Promise((resolve, reject) => {
      if (this.pending) {
        reject(new SmtpError("a command is already in flight", "protocol"));
        return;
      }
      const timer = setTimeout(
        () => this.fail(new SmtpError(`timed out waiting for ${command || "greeting"}`, "timeout")),
        COMMAND_TIMEOUT_MS
      );
      this.pending = { lines: [], timer, resolve: (r) => resolve(r), reject };
      if (command !== null) this.socket.write(`${command}\r\n`);
    }).then((reply) => {
      if (expect.length && !expect.includes(reply.code)) {
        throw new SmtpError(
          `${(command || "greeting").split(" ")[0]} failed: ${reply.lines.join(" | ")}`,
          reply.code
        );
      }
      return reply;
    });
  }
}

function connect({ host, port, secure }) {
  return new Promise((resolve, reject) => {
    const socket = secure
      ? tls.connect({ host, port, servername: host })
      : net.connect({ host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new SmtpError(`could not connect to ${host}:${port}`, "timeout"));
    }, CONNECT_TIMEOUT_MS);
    socket.once(secure ? "secureConnect" : "connect", () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once("error", (err) => {
      clearTimeout(timer);
      reject(new SmtpError(err.message, "connect"));
    });
  });
}

function upgrade(socket, host) {
  return new Promise((resolve, reject) => {
    const secure = tls.connect({ socket, servername: host }, () => resolve(secure));
    secure.once("error", (err) => reject(new SmtpError(err.message, "starttls")));
  });
}

/**
 * Deliver one message.
 *
 * `envelopeFrom` and `to` are the SMTP envelope, which is *not* the same thing
 * as the From: and To: headers — a bounce goes to the envelope sender, and
 * that is what a mail server checks against SPF.
 */
async function sendMail({ host, port, secure, user, pass, envelopeFrom, to, raw }) {
  const recipients = [].concat(to).filter(Boolean);
  if (!recipients.length) throw new SmtpError("no recipients", "usage");

  let socket = await connect({ host, port, secure });
  let conv = new Conversation(socket);

  try {
    await conv.send(null, [220]);

    const me = os.hostname() || "localhost";
    let reply = await conv.send(`EHLO ${me}`, [250]);
    let extensions = reply.lines.map((l) => l.slice(4).toUpperCase());

    if (!secure && extensions.some((e) => e.startsWith("STARTTLS"))) {
      await conv.send("STARTTLS", [220]);
      socket.removeAllListeners("data");
      socket.removeAllListeners("error");
      socket.removeAllListeners("close");
      socket = await upgrade(socket, host);
      conv = new Conversation(socket);
      // The extension list is re-read after the upgrade: a server may only
      // advertise AUTH once the channel is encrypted and it would be wrong to
      // trust anything it said in the clear.
      reply = await conv.send(`EHLO ${me}`, [250]);
      extensions = reply.lines.map((l) => l.slice(4).toUpperCase());
    }

    if (user && pass) {
      const authLine = extensions.find((e) => e.startsWith("AUTH")) || "";
      if (authLine.includes("PLAIN")) {
        const token = Buffer.from(`\0${user}\0${pass}`).toString("base64");
        await conv.send(`AUTH PLAIN ${token}`, [235]);
      } else if (authLine.includes("LOGIN")) {
        await conv.send("AUTH LOGIN", [334]);
        await conv.send(Buffer.from(user).toString("base64"), [334]);
        await conv.send(Buffer.from(pass).toString("base64"), [235]);
      } else {
        throw new SmtpError(`server offers no supported AUTH (${authLine})`, "auth");
      }
    }

    await conv.send(`MAIL FROM:<${envelopeFrom}>`, [250]);
    for (const rcpt of recipients) {
      await conv.send(`RCPT TO:<${rcpt}>`, [250, 251]);
    }
    await conv.send("DATA", [354]);

    // Dot-stuffing: a line that is just "." would end the message early.
    const body = raw.replace(/\r?\n/g, "\r\n").replace(/^\./gm, "..");
    socket.write(`${body}\r\n.\r\n`);
    const accepted = await conv.send(null, [250]);

    try {
      await conv.send("QUIT", [221]);
    } catch {
      // A server that hangs up instead of answering QUIT has still accepted
      // the message; the 250 above is what matters.
    }
    return { accepted: true, reply: accepted.lines.join(" ") };
  } finally {
    socket.destroy();
  }
}

/* --- MIME ----------------------------------------------------------------- */

function messageId(domain) {
  return `<${crypto.randomBytes(16).toString("hex")}@${domain}>`;
}

/** RFC 2047 encoding, needed the moment a subject contains a non-ASCII byte. */
function encodeHeader(value) {
  const v = String(value).replace(/[\r\n]/g, " ");
  if (/^[\x20-\x7e]*$/.test(v)) return v;
  return `=?UTF-8?B?${Buffer.from(v, "utf8").toString("base64")}?=`;
}

function encodeAddress({ name, email }) {
  return name ? `${encodeHeader(name)} <${email}>` : email;
}

function base64Lines(buf) {
  return buf.toString("base64").replace(/(.{76})/g, "$1\r\n");
}

/**
 * Build the message.
 *
 * Structure depends on what is actually present, because an empty MIME part is
 * worse than no part: text only is a plain message, text plus HTML is
 * multipart/alternative and attachments wrap whatever that produced in
 * multipart/mixed.
 */
function buildMessage({ from, to, subject, text, html, attachments = [], replyTo, headers: extra = {}, domain }) {
  const boundary = () => `--=_${crypto.randomBytes(12).toString("hex")}`;
  const headers = [
    `From: ${encodeAddress(from)}`,
    `To: ${[].concat(to).map((t) => (typeof t === "string" ? t : encodeAddress(t))).join(", ")}`,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId(domain)}`,
    "MIME-Version: 1.0",
  ];
  if (replyTo) headers.push(`Reply-To: ${encodeAddress(replyTo)}`);
  for (const [name, value] of Object.entries(extra)) {
    // Header names are ours (List-Unsubscribe and the like); values are
    // stripped of line breaks so nothing can inject a header of its own.
    if (/^[A-Za-z][A-Za-z0-9-]*$/.test(name)) headers.push(`${name}: ${String(value).replace(/[\r\n]+/g, " ")}`);
  }

  let contentHeaders;
  let body;

  const textPart = () =>
    `Content-Type: text/plain; charset=utf-8\r\n` +
    `Content-Transfer-Encoding: base64\r\n\r\n` +
    base64Lines(Buffer.from(text || "", "utf8"));

  const htmlPart = () =>
    `Content-Type: text/html; charset=utf-8\r\n` +
    `Content-Transfer-Encoding: base64\r\n\r\n` +
    base64Lines(Buffer.from(html, "utf8"));

  if (html) {
    const alt = boundary();
    contentHeaders = [`Content-Type: multipart/alternative; boundary="${alt}"`];
    body =
      `--${alt}\r\n${textPart()}\r\n` +
      `--${alt}\r\n${htmlPart()}\r\n` +
      `--${alt}--`;
  } else {
    contentHeaders = [
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: base64",
    ];
    body = base64Lines(Buffer.from(text || "", "utf8"));
  }

  if (attachments.length) {
    const mixed = boundary();
    const inner = html
      ? `${contentHeaders.join("\r\n")}\r\n\r\n${body}`
      : `${contentHeaders.join("\r\n")}\r\n\r\n${body}`;
    const parts = [`--${mixed}\r\n${inner}`];
    for (const a of attachments) {
      parts.push(
        `--${mixed}\r\n` +
        `Content-Type: ${a.type || "application/octet-stream"}; name="${encodeHeader(a.filename)}"\r\n` +
        `Content-Disposition: ${a.inline ? "inline" : "attachment"}; filename="${encodeHeader(a.filename)}"\r\n` +
        (a.cid ? `Content-ID: <${a.cid}>\r\n` : "") +
        `Content-Transfer-Encoding: base64\r\n\r\n` +
        base64Lines(a.content)
      );
    }
    contentHeaders = [`Content-Type: multipart/mixed; boundary="${mixed}"`];
    body = `${parts.join("\r\n")}\r\n--${mixed}--`;
  }

  return `${headers.concat(contentHeaders).join("\r\n")}\r\n\r\n${body}`;
}

module.exports = { sendMail, buildMessage, encodeHeader, SmtpError };
