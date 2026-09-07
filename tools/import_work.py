#!/usr/bin/env python3
"""Import the client's event photography into the site.

The folders under "7lorence upd" are Florence's *event work* rather than shop
stock: weddings, wedding cakes, birthdays, airport welcomes, and the floral
accessories they make for named events. They are photographs of jobs, so they
are imported as a body of work with categories, not as products with prices.

Two folders, "Sandwich" and "sandwitch 2.0", are two editions of one event
series and are merged. Everything else maps one-to-one.

Output: public/img/work/<category>/NN-{600,1000,1600}.webp and
data/work.seed.json. EXIF is stripped on the way through, as it is for every
other image on this site — these came off phones and carry locations.
"""
import json, subprocess, sys
from pathlib import Path

SRC = Path("/home/user/7lorence upd")
DST = Path(__file__).resolve().parent.parent
IMG = DST / "public/img/work"
WORK = DST / "data/work.json"

# Where the zips are unpacked to. WhatsApp bundles arrive zipped, and unpacking
# into the source folder would litter the client's own directory.
UNZIP = DST / "data/.work-src"

# folder on disk -> category slug. Two folders share one slug on purpose.
FOLDERS = {
    "weddings": "weddings",
    "wedding cakes": "wedding-cakes",
    "birthdays": "celebrations",
    "airport pickups": "airport-welcomes",
    "ambeats": "am-beats",
    "Sandwich": "sandwich",
    "sandwitch 2.0": "sandwich",
    "the alternative": "the-alternative",
}

WIDTHS = (600, 1000, 1600)


def unpack():
    """Extract every WhatsApp zip into a working directory, once."""
    UNZIP.mkdir(parents=True, exist_ok=True)
    for folder in sorted(SRC.iterdir()):
        if not folder.is_dir():
            continue
        out = UNZIP / folder.name
        out.mkdir(parents=True, exist_ok=True)
        for z in sorted(folder.glob("*.zip")):
            subprocess.run(["unzip", "-o", "-q", "-j", str(z), "-d", str(out)], check=True)
    return UNZIP


def probe(path):
    out = subprocess.run(["identify", "-format", "%w %h", str(path)],
                         capture_output=True, text=True, check=True).stdout.split()
    return int(out[0]), int(out[1])


def render(src, out_base):
    """Write <out_base>-<w>.webp for each width; return a manifest entry."""
    out_base.parent.mkdir(parents=True, exist_ok=True)
    made = []
    for w in WIDTHS:
        out = out_base.with_name(f"{out_base.name}-{w}.webp")
        subprocess.run(["magick", str(src), "-auto-orient", "-strip",
                        "-resize", f"{w}x{w}>", "-quality", "82", str(out)],
                       check=True, capture_output=True)
        made.append({"w": w, "src": "/" + str(out.relative_to(DST / "public"))})
    w, h = probe(src)
    return {
        "srcset": made,
        "width": w,
        "height": h,
        # Recorded so a template can lay portraits and landscapes out
        # differently without measuring anything at render time.
        "shape": "landscape" if w > h * 1.05 else ("portrait" if h > w * 1.05 else "square"),
    }


def main():
    src = unpack()
    by_category = {}

    for folder_name, slug in FOLDERS.items():
        folder = src / folder_name
        if not folder.is_dir():
            print(f"  ! no folder {folder_name}", file=sys.stderr)
            continue
        files = sorted(f for f in folder.iterdir()
                       if f.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp"))
        bucket = by_category.setdefault(slug, [])
        for f in files:
            n = len(bucket) + 1
            bucket.append(render(f, IMG / slug / f"{n:02d}"))
        print(f"  {folder_name} -> {slug}: {len(files)} images")

    seed = {slug: images for slug, images in sorted(by_category.items())}
    WORK.write_text(json.dumps(seed, indent=2), encoding="utf-8")

    total = sum(len(v) for v in seed.values())
    print(f"\nwrote {WORK.relative_to(DST)} — {len(seed)} categories, {total} images")
    for slug, images in seed.items():
        shapes = {}
        for i in images:
            shapes[i["shape"]] = shapes.get(i["shape"], 0) + 1
        print(f"  {slug:18} {len(images):3}  {shapes}")


main()
