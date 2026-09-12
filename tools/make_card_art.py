#!/usr/bin/env python3
"""Generate the card shop's artwork and the templates that carry it.

Every card in the shop is original: a vector motif drawn here, in the brand's
own idiom — the logo is a single-line rose, so the motif library leans on
monoline botanical line art, with a few bolder filled motifs for birthdays.
Nothing is downloaded; nothing here is anyone else's copyright.

Vector, because the same SVG is drawn in the editor at screen size and by
Chrome at 300dpi for the print file, and a bitmap would have to be one or the
other. Artwork is drawn 3mm past the trim on every side so a full-bleed print
has ink to cut into rather than a white sliver.

Each design declares where its motif leaves room, and its zones are laid out
into that room — so a greeting never lands on top of the drawing. A design is
a motif × a paper × an ink × an occasion; the combinations are chosen by hand
below, not enumerated, because "every motif in every colour" is a catalogue
and not a shop.

Outputs:
    public/img/card-art/<slug>/{front,inside-left,inside-right,back}.svg
    data/card_designs.json    template entries, same schema as card_templates.json
"""
import json, math, random, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ART = ROOT / "public/img/card-art"
OUT = ROOT / "data/card_designs.json"

# Trim and bleed, in millimetres. These match card_templates.json's reference.
W, H, BLEED = 105.0, 148.0, 3.0

PAPERS = {
    "white": "#ffffff", "cream": "#fdf6ee", "blush": "#fbeff1", "sage": "#eef2ee",
    "stone": "#f4f1ea", "sky": "#eaf1f6", "butter": "#fdf3d8", "charcoal": "#23252a",
    "ink": "#111111", "rose": "#8d2748",
}
INKS = {
    "ink": "#111111", "white": "#ffffff", "red": "#c8102e", "rose": "#e0457b",
    "gold": "#b08d2f", "green": "#2f6b3a",
}
DARK_PAPERS = {"charcoal", "ink", "rose"}


# --------------------------------------------------------------------------
# SVG helpers. Everything is a string; a card front is a few hundred elements.

def rng(seed):
    return random.Random(seed)


def f(n):
    return f"{n:.2f}".rstrip("0").rstrip(".")


def path(d, stroke=None, fill="none", sw=0.5, opacity=None, cap="round", extra=""):
    a = [f'd="{d}"', f'fill="{fill}"']
    if stroke:
        a += [f'stroke="{stroke}"', f'stroke-width="{f(sw)}"',
              f'stroke-linecap="{cap}"', 'stroke-linejoin="round"']
    if opacity is not None:
        a.append(f'opacity="{f(opacity)}"')
    if extra:
        a.append(extra)
    return f"<path {' '.join(a)}/>"


def circle(cx, cy, r, stroke=None, fill="none", sw=0.5, opacity=None):
    a = [f'cx="{f(cx)}"', f'cy="{f(cy)}"', f'r="{f(r)}"', f'fill="{fill}"']
    if stroke:
        a += [f'stroke="{stroke}"', f'stroke-width="{f(sw)}"']
    if opacity is not None:
        a.append(f'opacity="{f(opacity)}"')
    return f"<circle {' '.join(a)}/>"


def ellipse(cx, cy, rx, ry, fill, rot=0, opacity=None):
    o = f' opacity="{f(opacity)}"' if opacity is not None else ""
    return (f'<ellipse cx="{f(cx)}" cy="{f(cy)}" rx="{f(rx)}" ry="{f(ry)}" fill="{fill}"'
            f'{o} transform="rotate({f(rot)} {f(cx)} {f(cy)})"/>')


def rect(x, y, w, h, fill, rot=0, opacity=None, rx=0):
    o = f' opacity="{f(opacity)}"' if opacity is not None else ""
    t = f' transform="rotate({f(rot)} {f(x + w / 2)} {f(y + h / 2)})"' if rot else ""
    r = f' rx="{f(rx)}"' if rx else ""
    return f'<rect x="{f(x)}" y="{f(y)}" width="{f(w)}" height="{f(h)}" fill="{fill}"{o}{r}{t}/>'


def line(x1, y1, x2, y2, stroke, sw=0.5, opacity=None):
    o = f' opacity="{f(opacity)}"' if opacity is not None else ""
    return (f'<line x1="{f(x1)}" y1="{f(y1)}" x2="{f(x2)}" y2="{f(y2)}" stroke="{stroke}" '
            f'stroke-width="{f(sw)}" stroke-linecap="round"{o}/>')


def group(children, transform=None, opacity=None):
    t = f' transform="{transform}"' if transform else ""
    o = f' opacity="{f(opacity)}"' if opacity is not None else ""
    return f"<g{t}{o}>{''.join(children)}</g>"


def svg(children, w=None, h=None):
    """A page-sized SVG with 3mm of overdraw on every side. The size is read
    when called, not when defined: the postcard pass swaps W and H."""
    w = W if w is None else w
    h = H if h is None else h
    return (f'<svg xmlns="http://www.w3.org/2000/svg" '
            f'viewBox="{f(-BLEED)} {f(-BLEED)} {f(w + 2 * BLEED)} {f(h + 2 * BLEED)}" '
            f'width="{f(w + 2 * BLEED)}mm" height="{f(h + 2 * BLEED)}mm">'
            + "".join(children) + "</svg>")


# --------------------------------------------------------------------------
# Botanical primitives, all monoline.

def leaf(x, y, length, angle, stroke, sw=0.5, fill="none", vein=True):
    """A single leaf: two arcs meeting at the tip, optional midrib."""
    a = math.radians(angle)
    tx, ty = x + length * math.cos(a), y + length * math.sin(a)
    px, py = -math.sin(a), math.cos(a)  # perpendicular
    bulge = length * 0.28
    c1 = (x + (tx - x) * 0.5 + px * bulge, y + (ty - y) * 0.5 + py * bulge)
    c2 = (x + (tx - x) * 0.5 - px * bulge, y + (ty - y) * 0.5 - py * bulge)
    d = (f"M{f(x)} {f(y)} Q{f(c1[0])} {f(c1[1])} {f(tx)} {f(ty)} "
         f"Q{f(c2[0])} {f(c2[1])} {f(x)} {f(y)}Z")
    out = [path(d, stroke, fill, sw)]
    if vein:
        out.append(line(x, y, x + (tx - x) * 0.82, y + (ty - y) * 0.82, stroke, sw * 0.8))
    return "".join(out)


def sprig(x, y, length, angle, stroke, sw=0.55, leaves=6, leaf_len=7, seed=1, fill="none"):
    """A stem with alternating leaves along it."""
    r = rng(seed)
    a = math.radians(angle)
    # Gentle curve: control point offset perpendicular.
    ex, ey = x + length * math.cos(a), y + length * math.sin(a)
    px, py = -math.sin(a), math.cos(a)
    bend = length * 0.18 * (1 if r.random() > 0.5 else -1)
    cx, cy = x + (ex - x) * 0.5 + px * bend, y + (ey - y) * 0.5 + py * bend
    out = [path(f"M{f(x)} {f(y)} Q{f(cx)} {f(cy)} {f(ex)} {f(ey)}", stroke, "none", sw)]
    for i in range(leaves):
        t = (i + 1) / (leaves + 1)
        # point on the quadratic
        bx = (1 - t) ** 2 * x + 2 * (1 - t) * t * cx + t ** 2 * ex
        by = (1 - t) ** 2 * y + 2 * (1 - t) * t * cy + t ** 2 * ey
        side = 1 if i % 2 == 0 else -1
        la = angle + side * (48 + r.uniform(-8, 8))
        ll = leaf_len * (1 - t * 0.35) * r.uniform(0.85, 1.1)
        out.append(leaf(bx, by, ll, la, stroke, sw * 0.9, fill))
    return "".join(out)


def rose_line(x, y, size, stroke, sw=0.6):
    """A stylised rose bloom in a few strokes: an outer cup, an inner spiral,
    and two sepals — the same idea as the brand mark, drawn fresh."""
    s = size
    cup = (f"M{f(x - s*0.5)} {f(y)} "
           f"C{f(x - s*0.55)} {f(y - s*0.55)} {f(x - s*0.2)} {f(y - s*0.95)} {f(x)} {f(y - s*0.72)} "
           f"C{f(x + s*0.2)} {f(y - s*0.95)} {f(x + s*0.55)} {f(y - s*0.55)} {f(x + s*0.5)} {f(y)} "
           f"C{f(x + s*0.42)} {f(y + s*0.3)} {f(x + s*0.15)} {f(y + s*0.42)} {f(x)} {f(y + s*0.42)} "
           f"C{f(x - s*0.15)} {f(y + s*0.42)} {f(x - s*0.42)} {f(y + s*0.3)} {f(x - s*0.5)} {f(y)}Z")
    # inner petals: a spiral tightening toward the centre
    spiral = (f"M{f(x - s*0.32)} {f(y - s*0.05)} "
              f"C{f(x - s*0.3)} {f(y - s*0.55)} {f(x + s*0.3)} {f(y - s*0.6)} {f(x + s*0.28)} {f(y - s*0.1)} "
              f"C{f(x + s*0.26)} {f(y + s*0.22)} {f(x - s*0.2)} {f(y + s*0.24)} {f(x - s*0.16)} {f(y - s*0.08)} "
              f"C{f(x - s*0.13)} {f(y - s*0.32)} {f(x + s*0.14)} {f(y - s*0.34)} {f(x + s*0.12)} {f(y - s*0.1)} "
              f"C{f(x + s*0.1)} {f(y + s*0.04)} {f(x - s*0.06)} {f(y + s*0.05)} {f(x - s*0.04)} {f(y - s*0.1)}")
    sepals = (f"M{f(x - s*0.45)} {f(y + s*0.1)} q{f(-s*0.35)} {f(s*0.15)} {f(-s*0.4)} {f(s*0.55)} "
              f"M{f(x + s*0.45)} {f(y + s*0.1)} q{f(s*0.35)} {f(s*0.15)} {f(s*0.4)} {f(s*0.55)} "
              f"M{f(x)} {f(y + s*0.42)} q{f(s*0.05)} {f(s*0.3)} 0 {f(s*0.62)}")
    return path(cup, stroke, "none", sw) + path(spiral, stroke, "none", sw * 0.9) \
        + path(sepals, stroke, "none", sw * 0.85)


def wreath(cx, cy, r, stroke, sw=0.5, leaves=22, seed=3, gap_deg=0, fill="none"):
    """A ring of leaves. `gap_deg` leaves an opening (for a greeting inside)."""
    rr = rng(seed)
    out = []
    span = 360 - gap_deg
    start = 90 + gap_deg / 2
    for i in range(leaves):
        a = start + span * (i / leaves)
        ar = math.radians(a)
        px, py = cx + r * math.cos(ar), cy + r * math.sin(ar)
        side = 1 if i % 2 == 0 else -1
        la = a + 90 + side * (38 + rr.uniform(-6, 6))
        out.append(leaf(px, py, r * 0.24 * rr.uniform(0.85, 1.1), la, stroke, sw, fill))
    # the stem the leaves hang off
    out.append(circle(cx, cy, r, stroke, "none", sw * 0.8))
    return "".join(out)


def laurel(cx, cy, r, stroke, sw=0.5, seed=5):
    """Two curved branches meeting at the bottom, open at the top."""
    out = []
    rr = rng(seed)
    for side in (-1, 1):
        pts = []
        for i in range(9):
            t = i / 8
            a = math.radians(95 + side * (10 + 140 * t))
            pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
        d = "M" + " L".join(f"{f(px)} {f(py)}" for px, py in pts)
        out.append(path(d, stroke, "none", sw))
        for i, (px, py) in enumerate(pts[1:-1]):
            tangent = math.degrees(math.atan2(pts[i + 2][1] - pts[i][1], pts[i + 2][0] - pts[i][0]))
            for lside in (-1, 1):
                out.append(leaf(px, py, r * 0.19 * rr.uniform(0.85, 1.1),
                                tangent + lside * 42, stroke, sw * 0.9))
    return "".join(out)


# --------------------------------------------------------------------------
# Motifs. Each returns (svg_children, text_area) where text_area is
# (x, y, w, h) in mm — the region the design leaves clear for a greeting.

def m_wreath(ink, accent, seed):
    r = 34
    cx, cy = W / 2, H * 0.42
    kids = [wreath(cx, cy, r, ink, 0.5, leaves=26, seed=seed)]
    # a few accent buds
    rr = rng(seed + 1)
    for i in range(5):
        a = math.radians(rr.uniform(0, 360))
        kids.append(circle(cx + r * math.cos(a), cy + r * math.sin(a), 1.4, None, accent))
    return kids, (cx - r * 0.7, cy - r * 0.42, r * 1.4, r * 0.84)


def m_sprig_corner(ink, accent, seed):
    kids = [
        sprig(-2, H + 2, 62, -62, ink, 0.6, leaves=8, leaf_len=9, seed=seed),
        sprig(6, H + 4, 44, -78, ink, 0.5, leaves=6, leaf_len=7, seed=seed + 1),
        sprig(W + 2, -2, 48, 118, ink, 0.5, leaves=6, leaf_len=7, seed=seed + 2),
    ]
    rr = rng(seed + 3)
    for i in range(4):
        kids.append(circle(rr.uniform(4, 34), rr.uniform(H - 40, H - 6), 1.2, None, accent))
    return kids, (12, 40, W - 24, 46)


def m_laurel(ink, accent, seed):
    cx, cy, r = W / 2, H * 0.5, 36
    kids = [laurel(cx, cy, r, ink, 0.55, seed=seed)]
    kids.append(circle(cx, cy + r, 1.6, None, accent))
    return kids, (cx - r * 0.66, cy - r * 0.55, r * 1.32, r * 1.05)


def m_rose(ink, accent, seed):
    kids = [
        rose_line(W * 0.5, H * 0.3, 20, ink, 0.7),
        path(f"M{f(W*0.5)} {f(H*0.3+12.5)} C{f(W*0.5-2)} {f(H*0.55)} {f(W*0.5+3)} {f(H*0.7)} {f(W*0.48)} {f(H+3)}",
             ink, "none", 0.7),
        leaf(W * 0.49, H * 0.58, 13, 200, ink, 0.6),
        leaf(W * 0.495, H * 0.68, 12, -25, ink, 0.6),
    ]
    return kids, (12, H * 0.74, W - 24, 30)


def m_scatter(ink, accent, seed, shape="heart"):
    rr = rng(seed)
    kids = []
    for i in range(46):
        x, y = rr.uniform(-2, W + 2), rr.uniform(-2, H + 2)
        # keep the middle band clear
        if H * 0.36 < y < H * 0.64 and 8 < x < W - 8:
            continue
        s = rr.uniform(1.4, 3.6)
        col = accent if rr.random() < 0.45 else ink
        rot = rr.uniform(-30, 30)
        if shape == "heart":
            d = (f"M{f(x)} {f(y + s*0.9)} C{f(x - s*1.6)} {f(y - s*0.4)} {f(x - s*0.5)} {f(y - s*1.3)} {f(x)} {f(y - s*0.35)} "
                 f"C{f(x + s*0.5)} {f(y - s*1.3)} {f(x + s*1.6)} {f(y - s*0.4)} {f(x)} {f(y + s*0.9)}Z")
            kids.append(path(d, None, col, 0, extra=f'transform="rotate({f(rot)} {f(x)} {f(y)})"'))
        elif shape == "star":
            pts = []
            for k in range(10):
                rad = s if k % 2 == 0 else s * 0.45
                a = math.radians(-90 + k * 36)
                pts.append(f"{f(x + rad*math.cos(a))} {f(y + rad*math.sin(a))}")
            kids.append(path("M" + " L".join(pts) + "Z", None, col))
        else:  # dot
            kids.append(circle(x, y, s * 0.5, None, col))
    return kids, (10, H * 0.38, W - 20, H * 0.24)


def m_confetti(ink, accent, seed):
    rr = rng(seed)
    kids = []
    palette = [accent, ink, INKS["gold"], INKS["rose"]]
    for i in range(70):
        x, y = rr.uniform(-3, W + 3), rr.uniform(-3, H + 3)
        if H * 0.34 < y < H * 0.62 and 10 < x < W - 10:
            continue
        w_, h_ = rr.uniform(1.6, 4.2), rr.uniform(0.9, 2.2)
        kids.append(rect(x, y, w_, h_, rr.choice(palette), rot=rr.uniform(-60, 60),
                         opacity=rr.uniform(0.75, 1)))
    return kids, (10, H * 0.36, W - 20, H * 0.24)


def m_balloons(ink, accent, seed):
    rr = rng(seed)
    kids = []
    cols = [accent, INKS["gold"], INKS["rose"], ink]
    spots = [(W * 0.28, 34), (W * 0.5, 24), (W * 0.72, 38), (W * 0.38, 48), (W * 0.63, 54)]
    for i, (bx, by) in enumerate(spots):
        col = cols[i % len(cols)]
        rxy = rr.uniform(9, 12)
        kids.append(ellipse(bx, by, rxy * 0.86, rxy, col))
        kids.append(path(f"M{f(bx-1.6)} {f(by+rxy)} l1.6 2.4 l1.6 -2.4z", None, col))
        kids.append(path(f"M{f(bx)} {f(by+rxy+2.4)} q{f(rr.uniform(-6,6))} 30 {f(rr.uniform(-4,4))} {f(H - by - rxy + 6)}",
                         ink, "none", 0.4))
        kids.append(ellipse(bx - rxy * 0.3, by - rxy * 0.35, rxy * 0.18, rxy * 0.3, "#ffffff", rot=-20, opacity=0.5))
    return kids, (10, H * 0.66, W - 20, 36)


def m_bunting(ink, accent, seed):
    rr = rng(seed)
    kids = []
    cols = [accent, INKS["gold"], ink, INKS["rose"]]
    for row, (y0, sag) in enumerate([(14, 16), (34, 12)]):
        kids.append(path(f"M-3 {f(y0)} Q{f(W/2)} {f(y0+sag*2)} {f(W+3)} {f(y0)}", ink, "none", 0.45))
        n = 9
        for i in range(n + 1):
            t = i / n
            x = -3 + (W + 6) * t
            y = (1 - t) ** 2 * y0 + 2 * (1 - t) * t * (y0 + sag * 2) + t ** 2 * y0
            fw = 7
            kids.append(path(f"M{f(x-fw/2)} {f(y)} L{f(x+fw/2)} {f(y)} L{f(x)} {f(y+9)}Z",
                             None, cols[(i + row) % len(cols)]))
    return kids, (10, 62, W - 20, 44)


def m_candles(ink, accent, seed):
    kids = []
    n = 7
    for i in range(n):
        x = W * 0.18 + i * (W * 0.64 / (n - 1))
        ch = 26 + (i % 3) * 8
        y0 = H * 0.7
        col = accent if i % 2 == 0 else ink
        kids.append(rect(x - 1.6, y0 - ch, 3.2, ch, col, rx=0.4))
        kids.append(line(x, y0 - ch, x, y0 - ch - 4, ink, 0.4))
        kids.append(ellipse(x, y0 - ch - 6.5, 1.7, 2.8, INKS["gold"]))
        kids.append(ellipse(x, y0 - ch - 6, 0.8, 1.4, "#fff6d6"))
    kids.append(line(W * 0.1, H * 0.7, W * 0.9, H * 0.7, ink, 0.5))
    return kids, (10, H * 0.74, W - 20, 30)


def m_rings(ink, accent, seed):
    cx, cy = W / 2, H * 0.4
    kids = [circle(cx - 9, cy, 16, ink, "none", 0.9), circle(cx + 9, cy, 16, accent, "none", 0.9)]
    # a small stone
    kids.append(path(f"M{f(cx+9)} {f(cy-16-3.5)} l3 3.5 l-3 3.5 l-3 -3.5z", None, accent))
    return kids, (12, H * 0.62, W - 24, 34)


def m_arch(ink, accent, seed):
    kids = []
    for i, off in enumerate((0, 4, 8)):
        d = (f"M{f(18+off)} {f(H+3)} L{f(18+off)} {f(58)} A{f(W/2-18-off)} {f(W/2-18-off)} 0 0 1 "
             f"{f(W-18-off)} {f(58)} L{f(W-18-off)} {f(H+3)}")
        kids.append(path(d, ink if i != 1 else accent, "none", 0.55 if i else 0.75))
    kids.append(sprig(16, 84, 30, -95, ink, 0.5, leaves=5, leaf_len=6, seed=seed))
    kids.append(sprig(W - 16, 84, 30, -85, ink, 0.5, leaves=5, leaf_len=6, seed=seed + 1))
    return kids, (26, 66, W - 52, 46)


def m_moon_stars(ink, accent, seed):
    rr = rng(seed)
    kids = []
    cx, cy, r = W * 0.62, 40, 18
    # A crescent is the space between two arcs through the same two points.
    # The inner arc must have a radius of at least half the chord (r), or it
    # cannot reach both ends and the path collapses — which is why the first
    # version drew no moon at all. A larger radius bulges *less*, so 1.25r
    # inside r leaves a crescent thick on the left and tapering to the points.
    d = (f"M{f(cx)} {f(cy-r)} A{f(r)} {f(r)} 0 1 0 {f(cx)} {f(cy+r)} "
         f"A{f(r*1.25)} {f(r*1.25)} 0 0 1 {f(cx)} {f(cy-r)}Z")
    kids.append(path(d, None, accent))
    for i in range(18):
        x, y = rr.uniform(4, W - 4), rr.uniform(6, 78)
        if (x - cx) ** 2 + (y - cy) ** 2 < (r + 6) ** 2:
            continue
        s = rr.uniform(0.9, 2.2)
        kids.append(path(f"M{f(x)} {f(y-s)} L{f(x+s*0.3)} {f(y-s*0.3)} L{f(x+s)} {f(y)} L{f(x+s*0.3)} {f(y+s*0.3)} "
                         f"L{f(x)} {f(y+s)} L{f(x-s*0.3)} {f(y+s*0.3)} L{f(x-s)} {f(y)} L{f(x-s*0.3)} {f(y-s*0.3)}Z",
                         None, ink, opacity=rr.uniform(0.5, 1)))
    # clouds
    for (x, y, s) in [(22, 96, 1), (66, 108, 0.8)]:
        kids.append(path(f"M{f(x)} {f(y)} a{f(6*s)} {f(6*s)} 0 0 1 {f(11*s)} {f(-4*s)} a{f(7*s)} {f(7*s)} 0 0 1 {f(13*s)} {f(2*s)} "
                         f"a{f(5*s)} {f(5*s)} 0 0 1 {f(4*s)} {f(6*s)} l{f(-30*s)} 0 a{f(4*s)} {f(4*s)} 0 0 1 {f(2*s)} {f(-4*s)}z",
                         ink, "none", 0.5))
    return kids, (10, H * 0.78, W - 20, 26)


def m_house(ink, accent, seed):
    cx, base = W / 2, H * 0.62
    kids = [
        path(f"M{f(cx-22)} {f(base)} L{f(cx-22)} {f(base-26)} L{f(cx)} {f(base-46)} L{f(cx+22)} {f(base-26)} L{f(cx+22)} {f(base)}Z",
             ink, "none", 0.7),
        path(f"M{f(cx-26)} {f(base-23)} L{f(cx)} {f(base-48)} L{f(cx+26)} {f(base-23)}", ink, "none", 0.7),
        rect(cx - 4, base - 16, 8, 16, "none"),
        path(f"M{f(cx-4)} {f(base)} L{f(cx-4)} {f(base-16)} a4 4 0 0 1 8 0 L{f(cx+4)} {f(base)}", ink, "none", 0.6),
        rect(cx - 17, base - 22, 8, 8, "none"),
        path(f"M{f(cx-17)} {f(base-22)} h8 v8 h-8z M{f(cx-13)} {f(base-22)} v8 M{f(cx-17)} {f(base-18)} h8", ink, "none", 0.5),
        path(f"M{f(cx+9)} {f(base-22)} h8 v8 h-8z M{f(cx+13)} {f(base-22)} v8 M{f(cx+9)} {f(base-18)} h8", ink, "none", 0.5),
        rect(cx + 9, base - 42, 5, 10, accent),
        circle(cx, base - 8, 0.7, None, accent),
        line(cx - 40, base, cx + 40, base, ink, 0.5),
        sprig(cx - 30, base, 16, -100, ink, 0.45, leaves=4, leaf_len=4, seed=seed),
        sprig(cx + 30, base, 16, -80, ink, 0.45, leaves=4, leaf_len=4, seed=seed + 1),
    ]
    return kids, (12, H * 0.7, W - 24, 32)


def m_leaf_fall(ink, accent, seed):
    rr = rng(seed)
    kids = []
    for i in range(14):
        x, y = rr.uniform(0, W), rr.uniform(-2, H * 0.5)
        kids.append(leaf(x, y, rr.uniform(7, 12), rr.uniform(20, 160), ink, 0.45,
                         fill=accent if rr.random() < 0.3 else "none"))
    kids.append(line(14, H * 0.6, W - 14, H * 0.6, ink, 0.4))
    return kids, (12, H * 0.64, W - 24, 40)


def m_frame(ink, accent, seed):
    m = 8
    kids = [
        path(f"M{f(m)} {f(m)} H{f(W-m)} V{f(H-m)} H{f(m)}Z", ink, "none", 0.6),
        path(f"M{f(m+2.5)} {f(m+2.5)} H{f(W-m-2.5)} V{f(H-m-2.5)} H{f(m+2.5)}Z", ink, "none", 0.35),
    ]
    for (x, y) in [(m, m), (W - m, m), (m, H - m), (W - m, H - m)]:
        kids.append(circle(x, y, 1.6, None, accent))
    kids.append(sprig(W / 2 - 14, m + 2.5, 28, 0, ink, 0.45, leaves=6, leaf_len=4, seed=seed))
    return kids, (m + 8, H * 0.32, W - 2 * (m + 8), H * 0.36)


def m_sunburst(ink, accent, seed):
    kids = []
    cx, cy = W * 0.5, -6
    for i in range(23):
        a = math.radians(20 + i * (140 / 22))
        L = 200
        kids.append(line(cx, cy, cx + L * math.cos(a), cy + L * math.sin(a),
                         accent if i % 2 else ink, 0.35, opacity=0.55 if i % 2 else 0.8))
    kids.append(circle(cx, cy, 16, None, PAPERS["white"] if False else accent, opacity=1))
    return kids, (12, H * 0.5, W - 24, 44)


def m_stripes(ink, accent, seed):
    kids = []
    for i in range(-6, 24):
        x = i * 10.0
        kids.append(path(f"M{f(x)} {f(-BLEED)} L{f(x+40)} {f(H+BLEED)} L{f(x+45)} {f(H+BLEED)} L{f(x+5)} {f(-BLEED)}Z",
                         None, accent if i % 2 else ink, opacity=0.14 if i % 2 else 0.08))
    # a clear panel for the words
    kids.append(rect(12, H * 0.36, W - 24, H * 0.28, "#ffffff", opacity=0.92))
    kids.append(path(f"M12 {f(H*0.36)} H{f(W-12)} V{f(H*0.64)} H12Z", ink, "none", 0.5))
    return kids, (16, H * 0.38, W - 32, H * 0.24)


def m_terrazzo(ink, accent, seed):
    rr = rng(seed)
    kids = []
    cols = [accent, INKS["gold"], INKS["green"], ink, INKS["rose"]]
    for i in range(90):
        x, y = rr.uniform(-3, W + 3), rr.uniform(-3, H + 3)
        if H * 0.35 < y < H * 0.65 and 8 < x < W - 8:
            continue
        s = rr.uniform(1.2, 4.5)
        pts = []
        for k in range(rr.randint(5, 7)):
            a = math.radians(k * 360 / 6 + rr.uniform(-20, 20))
            rad = s * rr.uniform(0.6, 1)
            pts.append(f"{f(x + rad*math.cos(a))} {f(y + rad*math.sin(a))}")
        kids.append(path("M" + " L".join(pts) + "Z", None, rr.choice(cols), opacity=rr.uniform(0.6, 0.95)))
    return kids, (10, H * 0.37, W - 20, H * 0.26)


def m_champagne(ink, accent, seed):
    rr = rng(seed)
    kids = []
    for dx, tilt in ((-11, -10), (11, 10)):
        cx = W / 2 + dx
        g = [
            path(f"M{f(cx-5)} {f(52)} q0 22 5 22 q5 0 5 -22 z", ink, "none", 0.6),
            line(cx, 74, cx, 92, ink, 0.6), line(cx - 6, 92, cx + 6, 92, ink, 0.6),
            path(f"M{f(cx-4.6)} {f(56)} q0 17 4.6 17 q4.6 0 4.6 -17 z", None, accent, opacity=0.5),
        ]
        kids.append(group(g, transform=f"rotate({tilt} {f(cx)} 92)"))
    for i in range(18):
        x, y = rr.uniform(W * 0.25, W * 0.75), rr.uniform(14, 50)
        kids.append(circle(x, y, rr.uniform(0.5, 1.4), ink, "none", 0.35))
    return kids, (12, H * 0.68, W - 24, 34)


def m_envelope(ink, accent, seed):
    cx, cy, ew, eh = W / 2, H * 0.36, 52, 34
    x0, y0 = cx - ew / 2, cy - eh / 2
    kids = [
        path(f"M{f(x0)} {f(y0)} h{f(ew)} v{f(eh)} h{f(-ew)}z", ink, "none", 0.6),
        path(f"M{f(x0)} {f(y0)} L{f(cx)} {f(y0+eh*0.58)} L{f(x0+ew)} {f(y0)}", ink, "none", 0.6),
        path(f"M{f(x0)} {f(y0+eh)} L{f(x0+ew*0.42)} {f(y0+eh*0.5)} M{f(x0+ew)} {f(y0+eh)} L{f(x0+ew*0.58)} {f(y0+eh*0.5)}",
             ink, "none", 0.45),
        circle(cx, y0 + eh * 0.58, 2.2, None, accent),
    ]
    return kids, (12, H * 0.62, W - 24, 38)


def m_dots_grid(ink, accent, seed):
    kids = []
    for gy in range(0, int(H) + 8, 8):
        for gx in range(0, int(W) + 8, 8):
            if H * 0.34 < gy < H * 0.66 and 6 < gx < W - 6:
                continue
            kids.append(circle(gx, gy, 0.8, None, accent if (gx // 8 + gy // 8) % 3 == 0 else ink,
                               opacity=0.45))
    return kids, (12, H * 0.37, W - 24, H * 0.26)


MOTIFS = {
    "wreath": m_wreath, "sprig-corner": m_sprig_corner, "laurel": m_laurel, "rose": m_rose,
    "hearts": lambda i, a, s: m_scatter(i, a, s, "heart"),
    "stars": lambda i, a, s: m_scatter(i, a, s, "star"),
    "dots": lambda i, a, s: m_scatter(i, a, s, "dot"),
    "confetti": m_confetti, "balloons": m_balloons, "bunting": m_bunting, "candles": m_candles,
    "rings": m_rings, "arch": m_arch, "moon-stars": m_moon_stars, "house": m_house,
    "leaf-fall": m_leaf_fall, "frame": m_frame, "sunburst": m_sunburst, "stripes": m_stripes,
    "terrazzo": m_terrazzo, "champagne": m_champagne, "envelope": m_envelope,
    "dots-grid": m_dots_grid,
}


# --------------------------------------------------------------------------
# The designs. Chosen by hand: motif × paper × ink × occasion × greeting.
# `cats` are the taxonomy slugs the card is listed under (occasions + traits).

def D(slug, title, occasion, motif, paper, ink, accent, greeting, cats, sub=None, seed=None):
    return dict(slug=slug, title=title, occasion=occasion, motif=motif, paper=paper,
                ink=ink, accent=accent, greeting=greeting, sub=sub, cats=cats,
                seed=seed if seed is not None else abs(hash(slug)) % 10_000)


DESIGNS = [
    # --- Birthday -----------------------------------------------------------
    D("birthday-balloons", "Birthday Balloons", "Birthday", "balloons", "cream", "ink", "red",
      "Happy Birthday", ["birthday", "most-popular", "new-designs"], "to you"),
    D("birthday-candles", "Make a Wish", "Birthday", "candles", "sky", "ink", "rose",
      "Make a wish", ["birthday", "most-popular"], "and don't tell anyone"),
    D("birthday-confetti", "Confetti Day", "Birthday", "confetti", "white", "ink", "rose",
      "It's your day", ["birthday", "funny"], "eat the cake first"),
    D("birthday-bunting", "Bunting & Cake", "Birthday", "bunting", "butter", "ink", "red",
      "Happy Birthday", ["birthday"], None),
    D("birthday-stars", "Written in the Stars", "Birthday", "stars", "charcoal", "white", "gold",
      "Happy Birthday", ["birthday", "new-designs"], "shine on"),
    D("birthday-sunburst", "Big Day", "Birthday", "sunburst", "butter", "ink", "gold",
      "Another trip round the sun", ["birthday", "funny"], None),
    D("birthday-terrazzo", "Terrazzo Birthday", "Birthday", "terrazzo", "stone", "ink", "rose",
      "Happy Birthday", ["birthday", "new-designs"], None),
    # --- Anniversary --------------------------------------------------------
    D("anniversary-rings", "Two Rings", "Anniversary", "rings", "cream", "ink", "gold",
      "Happy Anniversary", ["anniversary", "most-popular"], "still the one"),
    D("anniversary-rose", "A Single Rose", "Anniversary", "rose", "white", "ink", "red",
      "Happy Anniversary", ["anniversary"], "all these years"),
    D("anniversary-hearts", "Scattered Hearts", "Anniversary", "hearts", "blush", "ink", "rose",
      "Happy Anniversary", ["anniversary", "love"], None),
    # --- Wedding ------------------------------------------------------------
    D("wedding-arch", "The Arch", "Wedding", "arch", "cream", "ink", "gold",
      "Congratulations", ["wedding", "most-popular"], "on your wedding day"),
    D("wedding-laurel", "Laurel Wedding", "Wedding", "laurel", "white", "ink", "green",
      "Mr & Mrs", ["wedding"], None),
    D("wedding-rings-dark", "Rings at Night", "Wedding", "rings", "ink", "white", "gold",
      "Just Married", ["wedding", "new-designs"], None),
    D("wedding-champagne", "Champagne", "Wedding", "champagne", "sky", "ink", "gold",
      "To the happy couple", ["wedding", "engagement"], None),
    # --- Engagement ---------------------------------------------------------
    D("engagement-rings", "She Said Yes", "Engagement", "rings", "blush", "ink", "rose",
      "She said yes", ["engagement", "most-popular"], None),
    D("engagement-champagne", "Pop the Cork", "Engagement", "champagne", "cream", "ink", "gold",
      "Congratulations", ["engagement"], "on your engagement"),
    # --- New baby -----------------------------------------------------------
    D("baby-moon", "Moon & Stars", "New baby", "moon-stars", "sky", "ink", "gold",
      "Welcome, little one", ["new-baby", "most-popular"], None),
    D("baby-moon-blush", "Sweet Dreams", "New baby", "moon-stars", "blush", "ink", "rose",
      "Hello, baby", ["new-baby"], None),
    D("baby-dots", "Tiny Dots", "New baby", "dots", "sage", "ink", "green",
      "A new arrival", ["new-baby", "new-designs"], None),
    # --- New home -----------------------------------------------------------
    D("home-house", "New Home", "New home", "house", "cream", "ink", "red",
      "Happy New Home", ["new-home", "most-popular"], None),
    D("home-dots-grid", "Housewarming", "New home", "dots-grid", "white", "ink", "gold",
      "New home, new memories", ["new-home"], None),
    # --- New job ------------------------------------------------------------
    D("job-sunburst", "Onwards", "New job", "sunburst", "white", "ink", "green",
      "Congratulations on the new job", ["new-job", "congratulations"], None),
    D("job-stripes", "Corner Office", "New job", "stripes", "stone", "ink", "gold",
      "You got it", ["new-job", "funny"], "obviously"),
    # --- Congratulations ----------------------------------------------------
    D("congrats-confetti", "Confetti Congrats", "Congratulations", "confetti", "white", "ink", "gold",
      "Congratulations", ["congratulations", "most-popular"], None),
    D("congrats-laurel", "Laurels", "Congratulations", "laurel", "sage", "ink", "green",
      "Well done", ["congratulations", "graduation"], "you earned this"),
    D("congrats-stars-dark", "Star Turn", "Congratulations", "stars", "ink", "white", "gold",
      "Congratulations", ["congratulations", "new-designs"], None),
    # --- Thank you ----------------------------------------------------------
    D("thanks-wreath", "Wreath of Thanks", "Thank you", "wreath", "cream", "ink", "gold",
      "Thank you", ["thank-you", "most-popular"], None),
    D("thanks-sprig", "Botanical Thanks", "Thank you", "sprig-corner", "white", "green", "gold",
      "Thank you", ["thank-you"], "so much"),
    D("thanks-envelope", "A Note of Thanks", "Thank you", "envelope", "butter", "ink", "red",
      "Thank you", ["thank-you", "just-a-note"], None),
    # --- Thinking of you ----------------------------------------------------
    D("thinking-sprig", "Thinking of You", "Thinking of you", "sprig-corner", "sage", "ink", "rose",
      "Thinking of you", ["thinking-of-you", "most-popular"], None),
    D("thinking-frame", "A Quiet Frame", "Thinking of you", "frame", "stone", "ink", "gold",
      "Thinking of you", ["thinking-of-you"], "today and always"),
    # --- Sympathy -----------------------------------------------------------
    D("sympathy-leaves", "With Sympathy", "Sympathy", "leaf-fall", "stone", "ink", "gold",
      "With deepest sympathy", ["sympathy", "most-popular"], None),
    D("sympathy-laurel", "In Remembrance", "Sympathy", "laurel", "white", "ink", "green",
      "In loving memory", ["sympathy"], None),
    D("sympathy-rose", "One Rose", "Sympathy", "rose", "cream", "ink", "ink",
      "Thinking of you at this time", ["sympathy", "thinking-of-you"], None),
    # --- Get well -----------------------------------------------------------
    D("getwell-sprig", "Get Well Soon", "Get well", "sprig-corner", "butter", "green", "gold",
      "Get well soon", ["get-well", "most-popular"], None),
    D("getwell-dots", "Feel Better", "Get well", "dots", "sky", "ink", "rose",
      "Feel better soon", ["get-well"], None),
    # --- Good luck ----------------------------------------------------------
    D("luck-stars", "Good Luck", "Good luck", "stars", "white", "ink", "gold",
      "Good luck", ["good-luck", "most-popular"], "you've got this"),
    D("luck-sunburst", "Break a Leg", "Good luck", "sunburst", "cream", "ink", "red",
      "Break a leg", ["good-luck", "funny"], None),
    # --- Just a note --------------------------------------------------------
    D("note-envelope", "Just a Note", "Just a note", "envelope", "white", "ink", "rose",
      "Just a note", ["just-a-note", "most-popular"], "to say hello"),
    D("note-frame", "Framed Note", "Just a note", "frame", "cream", "ink", "green",
      "Hello", ["just-a-note"], None),
    D("note-hearts", "Love Note", "Just a note", "hearts", "white", "ink", "red",
      "With love", ["just-a-note", "love", "anniversary"], None),
    # --- Photo-led: front is a full photo with a caption strip -------------
    D("photo-frame-cream", "Photo Frame", "Any occasion", "frame", "cream", "ink", "gold",
      "", ["photo-upload", "birthday", "anniversary"], None),
    D("photo-frame-white", "Clean Frame", "Any occasion", "frame", "white", "ink", "ink",
      "", ["photo-upload", "new-baby", "thank-you"], None),
    D("photo-dark", "Gallery", "Any occasion", "frame", "charcoal", "white", "gold",
      "", ["photo-upload", "wedding", "congratulations"], None),
]

PHOTO_LED = {"photo-frame-cream", "photo-frame-white", "photo-dark"}

# Postcards. Landscape, 148 x 105: one printed face and a back split between
# the message and the address, no envelope. Built with W/H swapped, so the
# motifs that scatter or tile across the page simply fill the wider shape;
# the motifs with a fixed portrait composition (the arch, the house) are not
# offered here because they would not.
POSTCARD_W, POSTCARD_H = 148.0, 105.0
POSTCARDS = [
    D("postcard-wreath", "Wreath Postcard", "Any occasion", "wreath", "cream", "ink", "gold",
      "Hello", ["postcards", "just-a-note", "thinking-of-you"], "from the garden"),
    D("postcard-confetti", "Confetti Postcard", "Birthday", "confetti", "white", "ink", "rose",
      "Happy Birthday", ["postcards", "birthday"], None),
    D("postcard-stars", "Night Sky Postcard", "Any occasion", "stars", "charcoal", "white", "gold",
      "Thinking of you", ["postcards", "thinking-of-you", "love"], None),
    D("postcard-terrazzo", "Terrazzo Postcard", "Thank You", "terrazzo", "stone", "ink", "rose",
      "Thank you", ["postcards", "thank-you"], None),
    D("postcard-leaves", "Falling Leaves Postcard", "Any occasion", "leaf-fall", "butter", "ink", "gold",
      "Just a note", ["postcards", "just-a-note", "get-well"], "to say hello"),
    D("postcard-photo", "Photo Postcard", "Any occasion", "frame", "white", "ink", "ink",
      "", ["postcards", "photo-upload"], None),
]


# --------------------------------------------------------------------------
# Building a design: artwork per page, and the template entry.

def inside_page(paper_hex, ink, accent, seed, corner="br"):
    """Inside pages get a small sprig in one corner and nothing else — the
    message has to be readable, and a drawing behind handwriting is not."""
    x, y, ang = {"br": (W + 2, H + 2, -125), "bl": (-2, H + 2, -55),
                 "tl": (-2, -2, 55), "tr": (W + 2, -2, 125)}[corner]
    kids = [rect(-BLEED, -BLEED, W + 2 * BLEED, H + 2 * BLEED, paper_hex),
            sprig(x, y, 30, ang, ink, 0.45, leaves=5, leaf_len=5, seed=seed, fill="none")]
    return svg(kids)


def back_page(paper_hex, ink):
    kids = [rect(-BLEED, -BLEED, W + 2 * BLEED, H + 2 * BLEED, paper_hex),
            rose_line(W / 2, H - 22, 6, ink, 0.45),
            f'<text x="{f(W/2)}" y="{f(H-8)}" text-anchor="middle" font-family="Cabin, sans-serif" '
            f'font-size="2.6" letter-spacing="0.6" fill="{ink}" opacity="0.75">FLORENCE</text>']
    return svg(kids)


def build(design):
    slug = design["slug"]
    paper_hex = PAPERS[design["paper"]]
    ink = INKS[design["ink"]]
    accent = INKS[design["accent"]]
    dark = design["paper"] in DARK_PAPERS
    kids, (tx, ty, tw, th) = MOTIFS[design["motif"]](ink, accent, design["seed"])

    front = svg([rect(-BLEED, -BLEED, W + 2 * BLEED, H + 2 * BLEED, paper_hex)] + kids)
    d = ART / slug
    d.mkdir(parents=True, exist_ok=True)
    (d / "front.svg").write_text(front, encoding="utf-8")
    (d / "inside-left.svg").write_text(inside_page(paper_hex, ink, accent, design["seed"], "bl"),
                                       encoding="utf-8")
    (d / "inside-right.svg").write_text(inside_page(paper_hex, ink, accent, design["seed"] + 7, "br"),
                                        encoding="utf-8")
    (d / "back.svg").write_text(back_page(paper_hex, ink), encoding="utf-8")

    text_ink = "white" if dark else "ink"
    fonts = ["oswald", "caveat", "cabin"]

    if slug in PHOTO_LED:
        # Photo-led: the frame motif is the border; the photo fills inside it.
        front_zones = [
            dict(kind="photo", x_mm=13, y_mm=13, w_mm=W - 26, h_mm=H - 44, rotation=0,
                 constraints=dict(min_px=900, fit="cover"), placeholder="Your photo", required=1),
            dict(kind="text", x_mm=13, y_mm=H - 28, w_mm=W - 26, h_mm=14, rotation=0,
                 constraints=dict(max_chars=40, fonts=["caveat", "oswald", "cabin"], size_pt=18,
                                  align="center"),
                 placeholder="A few words underneath", required=0),
        ]
        front_layouts = ["blank"]
    else:
        # The greeting sits in the room the motif left. A second, smaller line
        # beneath it when the design carries a subline.
        head_h = th * (0.62 if design["sub"] else 0.8)
        front_zones = [
            dict(kind="text", x_mm=round(tx, 1), y_mm=round(ty, 1), w_mm=round(tw, 1),
                 h_mm=round(head_h, 1), rotation=0,
                 constraints=dict(max_chars=36, fonts=fonts, size_pt=26 if tw > 70 else 22,
                                  align="center"),
                 placeholder=design["greeting"], required=1),
        ]
        if design["sub"]:
            front_zones.append(dict(
                kind="text", x_mm=round(tx, 1), y_mm=round(ty + head_h + 1, 1), w_mm=round(tw, 1),
                h_mm=round(th - head_h - 1, 1), rotation=0,
                constraints=dict(max_chars=48, fonts=["caveat", "cabin", "oswald"], size_pt=16,
                                 align="center"),
                placeholder=design["sub"], required=0))
        front_layouts = ["photo-top", "photo-full", "words-only", "blank"]

    pages = [
        dict(slug="front", label="Front of card", bg=paper_hex,
             art=f"/img/card-art/{slug}/front.svg", zones=front_zones, layouts=front_layouts),
        dict(slug="inside-left", label="Inside left", bg=paper_hex,
             art=f"/img/card-art/{slug}/inside-left.svg",
             zones=[dict(kind="photo", x_mm=14, y_mm=24, w_mm=W - 28, h_mm=100, rotation=0,
                         constraints=dict(min_px=600, fit="cover"), placeholder="Add a photo",
                         required=0)],
             layouts=["photo-page", "two-photos-page", "message-with-photo", "stickers-only", "blank"]),
        dict(slug="inside-right", label="Inside right", bg=paper_hex,
             art=f"/img/card-art/{slug}/inside-right.svg",
             zones=[dict(kind="text", x_mm=14, y_mm=24, w_mm=W - 28, h_mm=100, rotation=0,
                         constraints=dict(max_chars=260, fonts=["caveat", "cabin", "oswald"],
                                          size_pt=15, align="left"),
                         placeholder="Write your message", required=1)],
             layouts=["message", "message-with-photo", "photo-page", "blank"]),
        dict(slug="back", label="Back of card", bg=paper_hex,
             art=f"/img/card-art/{slug}/back.svg", editable=0, zones=[], layouts=[]),
    ]

    return dict(slug=slug, title=design["title"], occasion=design["occasion"],
                categories=design["cats"], text_ink=text_ink, pages=pages)


def postcard_back(paper_hex, ink):
    """The back of a postcard: a rule down the middle, a stamp box and three
    address lines on the right. The message goes on the left."""
    kids = [rect(-BLEED, -BLEED, W + 2 * BLEED, H + 2 * BLEED, paper_hex),
            path(f"M{f(W/2)} 10 L{f(W/2)} {f(H-10)}", ink, "none", 0.35),
            path(f"M{f(W-30)} 7 h20 v24 h-20 Z", ink, "none", 0.35)]
    for i in range(3):
        y = 56 + i * 12
        kids.append(path(f"M{f(W/2+10)} {f(y)} L{f(W-10)} {f(y)}", ink, "none", 0.3))
    kids.append(rose_line(W / 2 + 30, H - 12, 4, ink, 0.4))
    kids.append(f'<text x="{f(W/2+30)}" y="{f(H-4)}" text-anchor="middle" '
                f'font-family="Cabin, sans-serif" font-size="2.2" letter-spacing="0.6" '
                f'fill="{ink}" opacity="0.75">FLORENCE</text>')
    return svg(kids)


def build_postcard(design):
    slug = design["slug"]
    paper_hex = PAPERS[design["paper"]]
    ink = INKS[design["ink"]]
    accent = INKS[design["accent"]]
    dark = design["paper"] in DARK_PAPERS
    kids, (tx, ty, tw, th) = MOTIFS[design["motif"]](ink, accent, design["seed"])

    d = ART / slug
    d.mkdir(parents=True, exist_ok=True)
    front = svg([rect(-BLEED, -BLEED, W + 2 * BLEED, H + 2 * BLEED, paper_hex)] + kids)
    (d / "front.svg").write_text(front, encoding="utf-8")
    (d / "back.svg").write_text(postcard_back(paper_hex, ink), encoding="utf-8")

    text_ink = "white" if dark else "ink"
    fonts = ["oswald", "caveat", "cabin"]
    if design["motif"] == "frame":
        front_zones = [
            dict(kind="photo", x_mm=10, y_mm=10, w_mm=W - 20, h_mm=H - 20, rotation=0,
                 constraints=dict(min_px=900, fit="cover"), placeholder="Your photo", required=1),
        ]
    else:
        head_h = th * (0.62 if design["sub"] else 0.8)
        front_zones = [
            dict(kind="text", x_mm=round(tx, 1), y_mm=round(ty, 1), w_mm=round(tw, 1),
                 h_mm=round(head_h, 1), rotation=0,
                 constraints=dict(max_chars=36, fonts=fonts, size_pt=26 if tw > 70 else 22,
                                  align="center"),
                 placeholder=design["greeting"], required=1),
        ]
        if design["sub"]:
            front_zones.append(dict(
                kind="text", x_mm=round(tx, 1), y_mm=round(ty + head_h + 1, 1), w_mm=round(tw, 1),
                h_mm=round(th - head_h - 1, 1), rotation=0,
                constraints=dict(max_chars=48, fonts=["caveat", "cabin", "oswald"], size_pt=16,
                                 align="center"),
                placeholder=design["sub"], required=0))

    pages = [
        dict(slug="front", label="Front", bg=paper_hex,
             art=f"/img/card-art/{slug}/front.svg", zones=front_zones, layouts=["blank"]),
        dict(slug="back", label="Back", bg=paper_hex,
             art=f"/img/card-art/{slug}/back.svg",
             zones=[dict(kind="text", x_mm=8, y_mm=10, w_mm=W / 2 - 14, h_mm=H - 20, rotation=0,
                         constraints=dict(max_chars=220, fonts=["caveat", "cabin", "oswald"],
                                          size_pt=13, align="left"),
                         placeholder="Write your message", required=1),
                    dict(kind="text", x_mm=W / 2 + 10, y_mm=44, w_mm=W / 2 - 20, h_mm=40, rotation=0,
                         constraints=dict(max_chars=120, fonts=["cabin", "caveat", "oswald"],
                                          size_pt=11, align="left"),
                         placeholder="Name and address", required=0)],
             layouts=["blank"]),
    ]
    return dict(slug=slug, title=design["title"], occasion=design["occasion"],
                categories=design["cats"], text_ink=text_ink, pages=pages,
                w_mm=W, h_mm=H, format="postcard")


def main():
    global W, H
    ART.mkdir(parents=True, exist_ok=True)
    templates = [build(d) for d in DESIGNS]
    W, H = POSTCARD_W, POSTCARD_H
    templates += [build_postcard(d) for d in POSTCARDS]
    OUT.write_text(json.dumps({"_comment": "Generated by tools/make_card_art.py — edit that, not this.",
                               "templates": templates}, indent=2), encoding="utf-8")
    cats = {}
    for t in templates:
        for c in t["categories"]:
            cats[c] = cats.get(c, 0) + 1
    print(f"wrote {len(templates)} designs, {len(templates) * 4} SVGs -> {ART.relative_to(ROOT)}")
    for c, n in sorted(cats.items(), key=lambda kv: -kv[1]):
        print(f"  {c:18} {n}")


main()
