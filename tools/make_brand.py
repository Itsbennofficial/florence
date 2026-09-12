#!/usr/bin/env python3
"""Build the brand assets from the client's logo PDF.

The logo arrives as a two-page vector PDF: page 1 is white artwork on black,
page 2 is near-black artwork on white. Both carry a full-bleed background
rectangle.

This drops those rects, tightens the viewBox to the real ink bounds (the PDF
page has a wide margin, and left in place the mark renders tiny at a header's
height), and bakes the ink colour.

Two colourways rather than one `currentColor` file: an SVG loaded through
`<img>` is an isolated document and does **not** inherit `color` from the page,
so a currentColor logo comes out black on the black footer. Two files also keep
`<img alt>` as the accessible name, which a CSS mask would throw away.

Outputs into public/img/brand/:
    logo-ink.svg        full lockup, dark — for the white header
    logo-paper.svg      full lockup, light — for the black footer
    mark-ink.svg        the rose alone, dark
    mark-paper.svg      the rose alone, light
    icon.svg            favicon (SVG)
    favicon.ico         16/32/48 fallback
    apple-touch-icon.png    180x180
    og.png              1200x630 social card
"""
import re, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = Path("/home/user/Pictures/7lorence website/assets/flo logo davy.pdf")
OUT = ROOT / "public/img/brand"

PAGE_PT = 375.0
INK = "#111111"       # matches --c-fg
PAPER = "#ffffff"


def run(cmd, **kw):
    return subprocess.run(cmd, check=True, capture_output=True, text=True, **kw).stdout


def ink_bounds(page, fuzz="8%"):
    """True ink bounds of a page, as a viewBox in PDF points."""
    png = f"/tmp/brand-p{page}"
    run(["pdftoppm", "-r", "300", "-f", str(page), "-l", str(page),
         "-png", "-singlefile", str(SRC), png])
    full = run(["identify", "-format", "%w %h", f"{png}.png"]).split()
    trim = run(["convert", f"{png}.png", "-fuzz", fuzz, "-trim",
                "-format", "%w %h %X %Y", "info:"]).split()
    fw, fh = map(int, full)
    tw, th, tx, ty = (int(v.replace("+", "")) for v in trim)
    k = PAGE_PT
    return (tx / fw * k, ty / fh * k, tw / fw * k, th / fh * k), (tw / th)


def vector(page):
    """Page as SVG with the background rects removed. Colour is applied by paint()."""
    tmp = f"/tmp/brand-v{page}.svg"
    run(["pdftocairo", "-svg", "-f", str(page), "-l", str(page), str(SRC), tmp])
    svg = Path(tmp).read_text(encoding="utf-8")

    # The two full-bleed rects are the page background — they are what makes the
    # logo a black or white square instead of a transparent mark.
    svg = re.sub(r'<rect[^>]*?width="4[0-9.]+"[^>]*?/>', "", svg)

    return svg


def paint(svg, colour):
    """Bake a single ink colour over every remaining fill."""
    svg = re.sub(r'fill:rgb\([^)]*\)', f"fill:{colour}", svg)
    svg = re.sub(r'fill="rgb\([^)]*\)"', f'fill="{colour}"', svg)
    return svg


def drop_text(svg):
    """Remove the wordmark and its glyph definitions.

    The rose-only mark crops the lettering out of view, but the <use> elements
    and their glyph <path> defs stay in the file — three quarters of its weight,
    downloaded for nothing.
    """
    svg = re.sub(r"<use[^>]*/>", "", svg)
    svg = re.sub(r'<g id="glyph-[^"]*">.*?</g>', "", svg, flags=re.S)
    return svg


def reframe(svg, box, aspect, title):
    """Retarget the viewBox and give the file an accessible title."""
    x, y, w, h = box
    height = 100.0
    width = height * aspect
    svg = re.sub(
        r'<svg([^>]*?)width="[^"]*"\s+height="[^"]*"\s+viewBox="[^"]*"',
        f'<svg\\1width="{width:.2f}" height="{height:.2f}" '
        f'viewBox="{x:.2f} {y:.2f} {w:.2f} {h:.2f}" role="img" '
        f'aria-label="{title}"',
        svg, count=1)
    return svg


def main():
    if not SRC.exists():
        sys.exit(f"logo PDF not found: {SRC}")
    OUT.mkdir(parents=True, exist_ok=True)

    art = vector(2)
    title = "Florence — blossom in the garden of life"

    # --- full lockup -------------------------------------------------------
    box, aspect = ink_bounds(2)
    for name, colour in (("logo-ink", INK), ("logo-paper", PAPER)):
        (OUT / f"{name}.svg").write_text(
            reframe(paint(art, colour), box, aspect, title), encoding="utf-8")
    print(f"  logo-*.svg        viewBox={box[0]:.1f} {box[1]:.1f} {box[2]:.1f} {box[3]:.1f}  "
          f"aspect={aspect:.3f}")

    # --- the rose alone ----------------------------------------------------
    # The wordmark is illegible below about 80px, so a favicon or app icon uses
    # the bloom on its own. Measured, not guessed: this is the one crop that
    # takes the whole flower and none of the script that overlaps it.
    x, y, w, h = box
    mark_box = (x + w * 0.02, y, w * 0.26, h * 0.40)
    mark_aspect = mark_box[2] / mark_box[3]
    bare = drop_text(art)
    for name, colour in (("mark-ink", INK), ("mark-paper", PAPER)):
        (OUT / f"{name}.svg").write_text(
            reframe(paint(bare, colour), mark_box, mark_aspect, "Florence"),
            encoding="utf-8")
    # icon.svg carries its own black ground so it matches the .ico and the
    # apple-touch-icon rather than being a third, different-looking mark.
    ground = (f'<rect x="{mark_box[0] - mark_box[2] * 0.16:.2f}" '
              f'y="{mark_box[1] - mark_box[3] * 0.10:.2f}" '
              f'width="{mark_box[2] * 1.32:.2f}" height="{mark_box[3] * 1.20:.2f}" '
              f'fill="{INK}"/>')
    icon = reframe(paint(bare, PAPER), mark_box, mark_aspect, "Florence")
    icon = icon.replace("</defs>", "</defs>\n" + ground, 1)
    (OUT / "icon.svg").write_text(icon, encoding="utf-8")
    print(f"  mark-*.svg        aspect={mark_aspect:.3f}")

    # --- raster icons ------------------------------------------------------
    # Rendered through Chrome rather than ImageMagick's SVG reader: it is the
    # same engine that draws the site, so the icon cannot differ from the mark
    # the browser shows.
    def render_svg(svg_text, px, out_png, pad=0.12, bg=PAPER, ink=INK):
        html = (f'<html><body style="margin:0;width:{px}px;height:{px}px;background:{bg};'
                f'display:flex;align-items:center;justify-content:center;color:{ink}">'
                f'<div style="width:{100 - pad * 200:.0f}%;height:{100 - pad * 200:.0f}%;'
                f'display:flex;align-items:center;justify-content:center">{svg_text}</div>'
                f'<style>div>svg{{width:100%;height:100%;object-fit:contain}}</style>'
                f'</body></html>')
        Path("/tmp/brand-icon.html").write_text(html, encoding="utf-8")
        run(["google-chrome", "--headless", "--disable-gpu", "--no-sandbox",
             "--hide-scrollbars", "--user-data-dir=/tmp/brand-chrome",
             f"--screenshot={out_png}", f"--window-size={px},{px}",
             "--virtual-time-budget=3000", "file:///tmp/brand-icon.html"])

    # White rose on black, not black on white. A tab icon is 16px, and a
    # hairline drawing at 16px on white is a smudge of pale grey — inverted, the
    # solid black square is what carries at that size, and it matches the black
    # the rest of the brand is set on.
    light = re.sub(r'^.*?(<svg)', r'\1',
                   reframe(paint(bare, PAPER), mark_box, mark_aspect, "Florence"),
                   flags=re.S)
    for px, out in ((180, str(OUT / "apple-touch-icon.png")), (48, "/tmp/fav48.png"),
                    (32, "/tmp/fav32.png"), (16, "/tmp/fav16.png")):
        render_svg(light, px, out, pad=0.14, bg=INK, ink=PAPER)
    run(["convert", "/tmp/fav16.png", "/tmp/fav32.png", "/tmp/fav48.png",
         str(ROOT / "public/favicon.ico")])
    print("  apple-touch-icon.png, favicon.ico")

    # --- social card -------------------------------------------------------
    # 1200x630 is what WhatsApp, Facebook and X all crop from. Black, because
    # the lockup was drawn for black and the site's own footer is black.
    lockup = re.sub(r'^.*?(<svg)', r'\1', 
        reframe(paint(art, PAPER), box, aspect, title), flags=re.S)
    html = (f'<html><body style="margin:0;width:1200px;height:630px;background:#111;'
            f'display:flex;align-items:center;justify-content:center">'
            f'<div style="width:58%">{lockup}</div>'
            f'<style>div>svg{{width:100%;height:auto}}</style></body></html>')
    Path("/tmp/brand-og.html").write_text(html, encoding="utf-8")
    run(["google-chrome", "--headless", "--disable-gpu", "--no-sandbox",
         "--hide-scrollbars", "--user-data-dir=/tmp/brand-chrome",
         "--screenshot=" + str(OUT / "og.png"), "--window-size=1200,630",
         "--virtual-time-budget=3000", "file:///tmp/brand-og.html"])
    print("  og.png            1200x630")

    for f in sorted(OUT.iterdir()):
        print(f"    {f.name:24} {f.stat().st_size:>8,} bytes")


main()
