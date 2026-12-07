#!/usr/bin/env python3
"""Render the hero as two deliberate crops: a 3:2 wide one for desktop and a
4:5 tall one for phones. object-fit alone can't do this — a centre crop of a
tall portrait lands on the dresses, not the faces.

The year-round source is the client's photograph from The Alternative (Alt
Air Vol. 3): two guests in Florence flower crowns, 1426x2000. The Christmas
preset uses the velvet bow from the EUVA Beauty installation. Nothing is upscaled — the
largest wide rendition is the source width and the browser scales from there
on very wide screens."""
import hashlib, json, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public/img/hero"
OUT.mkdir(parents=True, exist_ok=True)

# Each preset is one photograph (or a wide/tall pair) and its two crops.
# `python3 tools/make_hero.py` renders the year-round hero;
# `python3 tools/make_hero.py christmas` renders the Christmas one. Switch the
# words in data/site.json (home.hero) at the same time.
PRESETS = {
    # The faces sit at roughly 50-60% of the height and the crown just above
    # them, so both crops are pulled down from the top rather than centred.
    "default": {
        "wide": ("assets/client/alt-corsage-hero.jpg", "1426x951+0+640", (1200, 1426)),   # 3:2
        "tall": ("assets/client/alt-corsage-hero.jpg", "1426x1782+0+150", (600, 900, 1400)),  # 4:5
    },
    # Christmas 2026: the client's own landscape crop of the velvet bow for
    # desktop, and the full portrait (bow, tails and bauble garland) for phones.
    "christmas": {
        "wide": ("assets/client/christmas/ribbon-landscape.jpg", "2800x1866+0+0", (1200, 1800, 2400)),
        "tall": ("assets/client/christmas/velvet-ribbon.jpg", "1867x2334+0+60", (600, 900, 1400)),
    },
}
preset = PRESETS[sys.argv[1] if len(sys.argv) > 1 else "default"]

manifest = {}
for name, (src, crop, widths) in preset.items():
    SRC = ROOT / src
    # The file names carry a hash of the source photograph. Hero images are
    # served immutable for a year, so a new photograph under the old name
    # would leave every returning visitor looking at the previous one.
    STAMP = hashlib.sha1(SRC.read_bytes()).hexdigest()[:8]
    entries = []
    for w in widths:
        dst = OUT / f"hero-{name}-{w}-{STAMP}.webp"
        subprocess.run(["magick", str(SRC), "-auto-orient", "-strip",
                        "-crop", crop, "+repage",
                        "-resize", f"{w}x", "-quality", "84", str(dst)],
                       check=True, capture_output=True)
        entries.append({"w": w, "src": f"/img/hero/{dst.name}"})
        print(f"  {dst.name}")
    manifest[name] = entries

for stale in OUT.glob("hero-*.webp"):
    if not any(e["src"].endswith(stale.name) for v in manifest.values() for e in v):
        stale.unlink(); print(f"  removed {stale.name}")

(ROOT / "data/hero.json").write_text(json.dumps(manifest, indent=2))
print("wrote data/hero.json")
