"use strict";

/**
 * Minimal HTML templating.
 *
 * `html` escapes every interpolated value by default. To emit markup that is
 * already trusted (a nested template, or a component's output) wrap it in
 * `raw()` — or return it from `html`, whose result is already marked safe.
 * Arrays are joined with no separator so `${items.map(...)}` just works.
 */

const RAW = Symbol("raw");

const ESCAPES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escape(value) {
  return String(value).replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

function raw(str) {
  return { [RAW]: String(str) };
}

function isRaw(v) {
  return v !== null && typeof v === "object" && RAW in v;
}

function resolve(value) {
  if (value === null || value === undefined || value === false) return "";
  if (isRaw(value)) return value[RAW];
  if (Array.isArray(value)) return value.map(resolve).join("");
  return escape(value);
}

function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) {
    out += resolve(values[i]) + strings[i + 1];
  }
  return raw(out);
}

/** Render a template result (or plain string) to a final HTML string. */
function toString(value) {
  return resolve(value);
}

/** Build a class attribute value from strings and conditionals. */
function cx(...parts) {
  return parts
    .flat()
    .filter((p) => typeof p === "string" && p.trim())
    .join(" ");
}

/** JSON safe to embed inside a <script> block. */
function jsonScript(value) {
  return raw(
    JSON.stringify(value)
      .replace(/</g, "\\u003c")
      .replace(/>/g, "\\u003e")
      .replace(/\u2028/g, "\\u2028")
      .replace(/\u2029/g, "\\u2029")
  );
}

module.exports = { html, raw, escape, toString, cx, jsonScript };
