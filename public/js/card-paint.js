/* ---------------------------------------------------------------------------
   Card paint: how a design element turns into CSS and SVG.

   Shared, verbatim, by the browser editor (imported as a module) and the
   server renderer (require()d by Node), so a text effect, a photo mask or a
   drawn line is computed by the same code on screen and at 300dpi. Pure
   functions of (kit, element); nothing here touches a DOM or a file.

   Everything is expressed in millimetres scaled by `k`, exactly as the
   renderer positions boxes, so a 0.6mm stroke is 0.6mm on a Standard card and
   the same fraction of a Giant one.
   --------------------------------------------------------------------------- */

const HEX = /^#[0-9a-f]{6}$/i;

/** A palette id or a #rrggbb the customer picked -> hex. */
export function colorHex(kit, value, fallback = "#111111") {
  if (typeof value === "string" && HEX.test(value)) return value.toLowerCase();
  const found = kit.colors.find((c) => c.id === value);
  return found ? found.hex : fallback;
}

export function fontOf(kit, id) {
  return kit.fonts.find((f) => f.id === id) || kit.fonts[0];
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

const mm = (v, k = 1) => `${(v * k).toFixed(3)}mm`;

/* --- Text ----------------------------------------------------------------- */

/** Inline style for a text item. `k` scales pt -> mm for a resized print. */
export function textStyle(kit, item, k = 1) {
  const font = fontOf(kit, item.font);
  const color = colorHex(kit, item.color);
  const effectColor = colorHex(kit, item.effect_color, "#ffffff");
  const parts = [
    `font-family:${font.stack}`,
    `font-size:${((item.size_pt / 72) * 25.4 * k).toFixed(3)}mm`,
    `line-height:${item.leading || 1.25}`,
    `color:${color}`,
    `text-align:${item.align || "center"}`,
  ];
  if (item.weight === "bold") parts.push("font-weight:700");
  if (item.italic) parts.push("font-style:italic");
  if (item.caps) parts.push("text-transform:uppercase");
  if (item.spacing) parts.push(`letter-spacing:${item.spacing}em`);
  switch (item.effect) {
    case "shadow": parts.push("text-shadow:0.03em 0.04em 0.06em rgba(0,0,0,0.45)"); break;
    case "lift": parts.push("text-shadow:0 0.08em 0.16em rgba(0,0,0,0.28)"); break;
    case "glow": parts.push(`text-shadow:0 0 0.12em ${effectColor},0 0 0.3em ${effectColor}`); break;
    case "outline": parts.push(`-webkit-text-stroke:0.035em ${effectColor}`, "paint-order:stroke fill"); break;
    default: break;
  }
  return parts.join(";");
}

/**
 * The text's own markup: escaped lines joined by <br>. A highlight wraps each
 * line in a span so the band follows the words rather than filling the box.
 */
export function textHtml(kit, item) {
  const lines = String(item.text || "").split("\n");
  if (item.effect === "highlight") {
    const bg = colorHex(kit, item.effect_color, "#f2c94c");
    return lines.map((line) => line
      ? `<span class="cz-hl" style="background:${bg}">${esc(line)}</span>`
      : "&nbsp;").join("<br>");
  }
  return lines.map((line) => (line ? esc(line) : "&nbsp;")).join("<br>");
}

/* --- Photo ----------------------------------------------------------------- */

/** Points on a heart, as percentages of a box, for a clip-path polygon. */
function heartPoints(n = 72) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    const x = 16 * Math.sin(t) ** 3;
    const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
    pts.push([50 + (x / 17) * 48, 50 - ((y - 0.5) / 15) * 46]);
  }
  return pts;
}

function starPoints(spikes = 5, inner = 0.42) {
  const pts = [];
  for (let i = 0; i < spikes * 2; i++) {
    const r = (i % 2 ? inner : 1) * 50;
    const a = -Math.PI / 2 + (i * Math.PI) / spikes;
    pts.push([50 + r * Math.cos(a), 52 + r * Math.sin(a)]);
  }
  return pts;
}

function hexPoints() {
  const pts = [];
  for (let i = 0; i < 6; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 3;
    pts.push([50 + 50 * Math.cos(a), 50 + 50 * Math.sin(a)]);
  }
  return pts;
}

/** A scalloped edge: bumps around a square, as a polygon. */
function scallopPoints(bumps = 8, depth = 5) {
  const pts = [];
  const per = 12;
  const side = (from, to, normal) => {
    for (let b = 0; b < bumps; b++) {
      for (let i = 0; i < per; i++) {
        const u = (b + i / per) / bumps;
        const bump = Math.sin((i / per) * Math.PI) * depth;
        const x = from[0] + (to[0] - from[0]) * u + normal[0] * bump;
        const y = from[1] + (to[1] - from[1]) * u + normal[1] * bump;
        pts.push([x, y]);
      }
    }
  };
  side([depth, depth], [100 - depth, depth], [0, -1]);
  side([100 - depth, depth], [100 - depth, 100 - depth], [1, 0]);
  side([100 - depth, 100 - depth], [depth, 100 - depth], [0, 1]);
  side([depth, 100 - depth], [depth, depth], [-1, 0]);
  return pts;
}

const poly = (pts) => `polygon(${pts.map(([x, y]) => `${x.toFixed(2)}% ${y.toFixed(2)}%`).join(",")})`;

const MASKS = {
  none: "",
  rounded: "inset(0 round 12%)",
  circle: "ellipse(50% 50% at 50% 50%)",
  arch: "inset(0 round 50% 50% 0 0 / 45% 45% 0 0)",
  heart: poly(heartPoints()),
  star: poly(starPoints()),
  hexagon: poly(hexPoints()),
  scallop: poly(scallopPoints()),
};

/**
 * Style for the frame around a photo: the mask, the border and the opacity.
 * A border is the frame's own background showing through a gap: the frame is
 * padded by the border width and the inner box is clipped to the same mask,
 * so the ring follows a circle or a heart as well as it does a square.
 */
export function photoFrameStyle(kit, item, k = 1) {
  const parts = [];
  const mask = MASKS[item.mask] || "";
  if (mask) parts.push(`clip-path:${mask}`);
  if (item.border_mm > 0) {
    parts.push(`padding:${mm(item.border_mm, k)}`, `background:${colorHex(kit, item.border_color, "#ffffff")}`);
  }
  if (item.opacity != null && item.opacity < 1) parts.push(`opacity:${item.opacity}`);
  return parts.join(";");
}

/** Style for the box inside the frame: the mask again, so the border is a ring. */
export function photoInnerStyle(kit, item) {
  const mask = MASKS[item.mask] || "";
  return mask ? `clip-path:${mask}` : "";
}

/** Style for the photo itself: pan, zoom, flip and filter. */
export function photoStyle(kit, item) {
  const filter = (kit.photo_filters || []).find((f) => f.id === item.filter);
  const parts = [
    `transform:translate(${((item.offset_x || 0) * 50).toFixed(3)}%,${((item.offset_y || 0) * 50).toFixed(3)}%)`
      + ` scale(${item.flip ? -(item.scale || 1) : item.scale || 1},${item.scale || 1})`,
  ];
  if (filter && filter.css) parts.push(`filter:${filter.css}`);
  return parts.join(";");
}

/** The wrapper style shared by every element kind: opacity and a flip. */
export function elementExtraStyle(item) {
  const parts = [];
  if (item.kind !== "photo" && item.opacity != null && item.opacity < 1) parts.push(`opacity:${item.opacity}`);
  return parts.join(";");
}

export function stickerStyle(item) {
  return item.flip ? "transform:scaleX(-1)" : "";
}

/* --- Shapes --------------------------------------------------------------- */

const pathOf = (pts) => `M${pts.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join("L")}Z`;

/** An SVG for a shape element, filling its box. Strokes stay a true mm wide. */
export function shapeSvg(kit, item, k = 1) {
  const fill = item.fill === "none" ? "none" : colorHex(kit, item.fill, "#111111");
  const stroke = item.stroke === "none" || !item.stroke ? "none" : colorHex(kit, item.stroke);
  const sw = stroke === "none" ? 0 : Math.max(0, Number(item.stroke_mm) || 0.6);
  const common = `fill="${fill}" stroke="${stroke}" vector-effect="non-scaling-stroke"`
    + ` style="stroke-width:${mm(sw, k)}"`;
  const lineCommon = `fill="none" stroke="${stroke === "none" ? fill : stroke}" vector-effect="non-scaling-stroke"`
    + ` stroke-linecap="round" style="stroke-width:${mm(sw || 0.6, k)}"`;
  let body;
  switch (item.shape) {
    case "circle": body = `<ellipse cx="50" cy="50" rx="49.5" ry="49.5" ${common}/>`; break;
    case "rounded": body = `<rect x="0.5" y="0.5" width="99" height="99" rx="12" ${common}/>`; break;
    case "pill": body = `<rect x="0.5" y="0.5" width="99" height="99" rx="50" ry="50" ${common}/>`; break;
    case "heart": body = `<path d="${pathOf(heartPoints())}" ${common}/>`; break;
    case "star": body = `<path d="${pathOf(starPoints())}" ${common}/>`; break;
    case "hexagon": body = `<path d="${pathOf(hexPoints())}" ${common}/>`; break;
    case "arch": body = `<path d="M0.5 99.5V50A49.5 49.5 0 0 1 99.5 50V99.5Z" ${common}/>`; break;
    case "scallop": body = `<path d="${pathOf(scallopPoints(6, 6))}" ${common}/>`; break;
    case "line": body = `<path d="M2 50H98" ${lineCommon}/>`; break;
    case "dashed": body = `<path d="M2 50H98" ${lineCommon} stroke-dasharray="6 5"/>`; break;
    case "wave": body = `<path d="M0 50c8-30 17-30 25 0s17 30 25 0 17-30 25 0 17 30 25 0" ${lineCommon}/>`; break;
    default: body = `<rect x="0.5" y="0.5" width="99" height="99" ${common}/>`;
  }
  // Every shape stretches to fill its box; strokes stay true because of
  // vector-effect, so a squashed circle is an ellipse with an even outline.
  return `<svg class="cz-item--shape" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${body}</svg>`;
}

/* --- Drawing -------------------------------------------------------------- */

/**
 * Freehand strokes. Points are stored as thousandths of the element's box so
 * the drawing stretches with it; the stroke width does not, because it is in
 * millimetres and vector-effect keeps it that way.
 */
export function drawSvg(kit, item, k = 1) {
  const color = colorHex(kit, item.color);
  const sw = Math.max(0.2, Number(item.width_mm) || 0.8);
  const paths = (item.strokes || []).map((pts) => {
    if (!pts.length) return "";
    if (pts.length === 1) {
      return `<circle cx="${pts[0][0]}" cy="${pts[0][1]}" r="1" fill="${color}"/>`;
    }
    const d = `M${pts.map(([x, y]) => `${x} ${y}`).join("L")}`;
    return `<path d="${d}" fill="none" stroke="${color}" stroke-linecap="round" stroke-linejoin="round"`
      + ` vector-effect="non-scaling-stroke" style="stroke-width:${mm(sw, k)}"/>`;
  }).join("");
  return `<svg class="cz-item--draw" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true">${paths}</svg>`;
}

/* --- Page patterns ----------------------------------------------------------- */

/**
 * A repeating background for a page, as CSS. The tile is an SVG data URI
 * sized in millimetres, so the pattern is the same density in print as on
 * screen. `paper` is the page colour underneath; `ink` the pattern colour.
 */
export function patternCss(kit, decor, paper, k = 1) {
  if (!decor || !decor.pattern || decor.pattern === "none") return "";
  const ink = colorHex(kit, decor.color, "#111111");
  // Fully percent-encoded and unquoted, so the value survives inside a
  // double-quoted style attribute and an element.style.cssText alike.
  const enc = (svg) => `url(data:image/svg+xml;utf8,${
    encodeURIComponent(svg).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)})`;
  const o = decor.opacity != null ? decor.opacity : 0.35;
  const tile = (w, h, body) =>
    enc(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${w} ${h}'><g opacity='${o}'>${body}</g></svg>`);
  const t = { dots: 8, stripes: 8, grid: 10, chevron: 12, confetti: 24, hearts: 14, stars: 16,
              terrazzo: 30, gingham: 12, waves: 16, leaves: 20 }[decor.pattern] || 10;
  const c = `${ink}`;
  let img;
  switch (decor.pattern) {
    case "dots": img = tile(8, 8, `<circle cx='4' cy='4' r='1.1' fill='${c}'/>`); break;
    case "stripes": img = tile(8, 8, `<path d='M0 0h4v8H0z' fill='${c}'/>`); break;
    case "grid": img = tile(10, 10, `<path d='M0 0h10v10' fill='none' stroke='${c}' stroke-width='0.5'/>`); break;
    case "chevron": img = tile(12, 12, `<path d='M0 8l6-6 6 6' fill='none' stroke='${c}' stroke-width='1.4'/>`); break;
    case "confetti": img = tile(24, 24, `<rect x='2' y='3' width='4' height='2' fill='${c}' transform='rotate(20 4 4)'/><rect x='14' y='6' width='4' height='2' fill='${c}' transform='rotate(-30 16 7)'/><circle cx='8' cy='16' r='1.3' fill='${c}'/><rect x='17' y='17' width='4' height='2' fill='${c}' transform='rotate(60 19 18)'/><circle cx='20' cy='2' r='1' fill='${c}'/>`); break;
    case "hearts": img = tile(14, 14, `<path d='M7 11C3.5 8.5 2 6.6 2 4.8 2 3.2 3.2 2 4.6 2c1 0 1.9.5 2.4 1.3C7.5 2.5 8.4 2 9.4 2 10.8 2 12 3.2 12 4.8c0 1.8-1.5 3.7-5 6.2z' fill='${c}'/>`); break;
    case "stars": img = tile(16, 16, `<path d='M8 2l1.5 4 4.2.2-3.3 2.6 1.2 4L8 10.5 4.4 12.8l1.2-4L2.3 6.2l4.2-.2z' fill='${c}'/>`); break;
    case "terrazzo": img = tile(30, 30, `<path d='M4 6l5-3 3 5-6 3z' fill='${c}'/><path d='M18 4l6 2-2 6-5-2z' fill='${c}' opacity='.7'/><path d='M8 20l4-4 4 3-3 5z' fill='${c}' opacity='.55'/><path d='M20 18l6 1 1 6-6-1z' fill='${c}'/><circle cx='26' cy='9' r='1.5' fill='${c}'/><circle cx='4' cy='26' r='1.2' fill='${c}'/>`); break;
    case "gingham": img = tile(12, 12, `<rect width='6' height='12' fill='${c}' opacity='.5'/><rect width='12' height='6' fill='${c}' opacity='.5'/>`); break;
    case "waves": img = tile(16, 16, `<path d='M0 8c4-4 4 4 8 0s4 4 8 0' fill='none' stroke='${c}' stroke-width='1'/>`); break;
    case "leaves": img = tile(20, 20, `<path d='M4 16C4 9 9 4 16 4c0 7-5 12-12 12z' fill='${c}'/><path d='M4 16L16 4' stroke='#fff' stroke-width='.6' opacity='.5'/>`); break;
    case "gradient":
      return `background:linear-gradient(${decor.angle || 160}deg, ${paper} 0%, ${ink} 100%)`;
    default: return "";
  }
  return `background-color:${paper};background-image:${img};background-size:${mm(t, k)} ${mm(t, k)}`;
}

export const PAINT_VERSION = 1;
