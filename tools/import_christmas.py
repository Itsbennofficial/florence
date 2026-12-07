#!/usr/bin/env python3
"""Render the Christmas Edit's photographs and write data/christmas.json.

Sources live in assets/client/christmas/ (the client's photographs from the
EUVA Beauty installation, resized to 2800px on the long edge, plus the
foldable-tree clip). Everything under public/img/christmas/ is derived and
gitignored; rsync carries it on deploy.

File names carry a hash of their source because .webp/.jpg/.mp4 are served
immutable for a year: a re-shot photograph under an old name would never
reach a returning visitor.

The product copy and prices are kept here, next to the photographs they
describe, and server/seed_christmas.js loads the JSON into the database.
Prices are the client's own (WhatsApp, 7 Dec 2026), in whole shillings.
"""
import hashlib, json, subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "assets/client/christmas"
OUT = ROOT / "public/img/christmas"
OUT.mkdir(parents=True, exist_ok=True)
WIDTHS = (600, 1000, 1600)


def stamp(path):
    return hashlib.sha1(path.read_bytes()).hexdigest()[:8]


def size(path):
    out = subprocess.run(["magick", "identify", "-format", "%w %h", str(path)],
                         check=True, capture_output=True, text=True).stdout
    w, h = out.split()
    return int(w), int(h)


written = set()


def render(name, src, crop=None, widths=WIDTHS):
    """One photograph at several widths. `crop` is an ImageMagick geometry
    applied before resizing, for the few places that need a fixed shape."""
    src = SRC / src
    h = stamp(src) + (hashlib.sha1(crop.encode()).hexdigest()[:4] if crop else "")
    entries = []
    for w in widths:
        dst = OUT / f"{name}-{w}-{h}.webp"
        if not dst.exists():
            cmd = ["magick", str(src), "-auto-orient", "-strip"]
            if crop:
                cmd += ["-gravity", "NorthWest", "-crop", crop, "+repage"]
            cmd += ["-resize", f"{w}x>", "-quality", "82", str(dst)]
            subprocess.run(cmd, check=True, capture_output=True)
        written.add(dst.name)
        entries.append({"w": w, "src": f"/img/christmas/{dst.name}"})
    nw, nh = size(OUT / entries[-1]["src"].rsplit("/", 1)[1])
    return {"widths": entries, "natural": {"w": nw, "h": nh}}


def photo(name, src, alt, crop=None):
    return {**render(name, src, crop), "alt": alt}


# --- The video: copied as-is (already web-encoded), plus a poster frame. ----
clip = SRC / "foldable-tree.mp4"
clip_name = f"foldable-tree-{stamp(clip)}.mp4"
(OUT / clip_name).write_bytes(clip.read_bytes())
written.add(clip_name)
poster_src = SRC / "foldable-tree-poster.jpg"
if not poster_src.exists():
    # 16.5s in: both trees standing, the white one fully opened.
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-ss", "16.5", "-i", str(clip),
                    "-frames:v", "1", "-q:v", "2", str(poster_src)], check=True)
poster_name = f"foldable-tree-poster-{stamp(poster_src)}.jpg"
subprocess.run(["magick", str(poster_src), "-strip", "-quality", "84", str(OUT / poster_name)], check=True)
written.add(poster_name)

PRODUCTS = [
    {
        "slug": "christmas-large-bauble",
        "title": "Large Bauble",
        "tag": "Red velvet, oversized",
        "kes": 4000,
        "variant": "Each",
        "description": "An oversized red velvet bauble that holds a whole wall on its own. "
                       "Pictured in a salon we dressed this season, under a ceiling of floating gift boxes.",
        "images": [("large-bauble", "large-bauble.jpg",
                    "A large red velvet bauble on a salon wall, with gift boxes hanging from the ceiling")],
    },
    {
        "slug": "christmas-velvet-garland-bauble",
        "title": "Velvet Garland Bauble",
        "tag": "A string of velvet baubles",
        "kes": 3800,
        "variant": "Each garland",
        "description": "A garland of red velvet baubles to swag across a shop window, a doorway or a mantel. "
                       "Here it runs under the velvet bow at a shop entrance.",
        "images": [("garland-landscape", "ribbon-landscape-2.jpg",
                    "A garland of red velvet baubles strung across a shop window under a velvet bow"),
                   ("garland-portrait", "velvet-ribbon.jpg",
                    "A red velvet bow and bauble garland over a shop door")],
    },
    {
        "slug": "christmas-velvet-ribbon",
        "title": "Large Velvet Ribbon",
        "tag": "The door-sized bow",
        "kes": 1800,
        "variant": "Each",
        "description": "A deep red velvet bow, big enough to crown a shop door, with long tails to the floor. "
                       "The quickest way to tell the street it's Christmas inside.",
        "images": [("ribbon-portrait", "velvet-ribbon.jpg",
                    "A large red velvet bow with long tails above a shop entrance"),
                   ("ribbon-landscape", "ribbon-landscape.jpg",
                    "Close up of a red velvet bow over a shop window")],
    },
    {
        "slug": "christmas-floating-boxes",
        "title": "20 Floating Boxes",
        "tag": "Gift boxes hung from the ceiling",
        "kes": 3800,
        "variant": "Set of 20",
        "description": "Twenty red-and-white wrapped gift boxes, hung at different heights so they seem to float. "
                       "They turn a ceiling into the decoration.",
        "images": [("floating-boxes", "floating-boxes.jpg",
                    "Red and white gift boxes hanging at different heights from a salon ceiling"),
                   ("floating-box", "floating-box-closeup.jpg",
                    "One red and white wrapped gift box hanging in mid-air")],
    },
    {
        "slug": "christmas-diy-tree",
        "title": "DIY Christmas Tree",
        "tag": "Tinsel cone tree",
        "kes": 3200,
        "variant": "Each",
        "description": "A tinsel cone tree in green with a blue base, built to stand in a corner or by a door. "
                       "Bright, cheerful and easy to put up yourself.",
        "images": [("diy-tree", "diy-tree.jpg",
                    "A green tinsel cone Christmas tree with a blue tinsel base standing in a shop doorway")],
    },
    {
        "slug": "christmas-foldable-tree",
        "title": "Foldable Christmas Tree",
        "tag": "Folds flat, opens in seconds",
        "kes": 2500,
        "variant": "Each",
        "description": "A full, decorated tree that folds down for storage and opens back out in seconds. "
                       "Up for the season, away in January, ready again next December.",
        "images": [("foldable-tree", "foldable-tree-poster.jpg",
                    "Two decorated foldable Christmas trees standing side by side")],
    },
    {
        "slug": "christmas-lights",
        "title": "50 m Lights",
        "tag": "Fairy lights, fifty metres",
        "kes": 3000,
        "variant": "50 metres",
        "description": "Fifty metres of fairy lights: enough to wrap a tree, line a shop window "
                       "or run along a whole ceiling.",
        "images": [("lights", "lights.jpg",
                    "Fairy lights glowing beside a garland of red velvet baubles")],
    },
]

products = []
for p in PRODUCTS:
    products.append({
        **{k: p[k] for k in ("slug", "title", "tag", "kes", "variant", "description")},
        "images": [photo(n, s, a) for n, s, a in p["images"]],
    })

# Page photography. The hero wide crop is the client's own landscape crop at
# 3:2; the phone crop is the floating-boxes ceiling at 4:5.
page = {
    "hero": {
        "wide": render("page-hero-wide", "ribbon-landscape-2.jpg", widths=(1200, 1600, 2400))["widths"],
        "tall": render("page-hero-tall", "floating-boxes.jpg", crop="1867x2334+0+120",
                       widths=(600, 900, 1400))["widths"],
        "alt": "A red velvet bow and bauble garland over a shop window",
    },
    "installation": [
        photo("storefront", "euva-storefront.jpg",
              "A shopfront dressed for Christmas with a velvet bow, bauble garland and a tree by the door"),
        photo("installation-ceiling", "floating-boxes.jpg",
              "Inside the salon: gift boxes floating from the ceiling"),
        photo("installation-bauble", "large-bauble.jpg",
              "A large velvet bauble on the salon wall"),
    ],
    "video": {"src": f"/img/christmas/{clip_name}", "poster": f"/img/christmas/{poster_name}",
              "title": "A foldable Christmas tree folding down and opening back up"},
}

for stale in OUT.iterdir():
    if stale.name not in written:
        stale.unlink()
        print(f"  removed {stale.name}")

(ROOT / "data/christmas.json").write_text(json.dumps({"products": products, "page": page}, indent=1) + "\n")
print(f"wrote data/christmas.json: {len(products)} products, {len(written)} files in public/img/christmas")
