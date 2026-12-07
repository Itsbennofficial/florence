#!/usr/bin/env python3
"""Render the priced catalogue and write data/catalogue.json.

Input: data/catalogue.sources.json (tracked: which photograph, its price and
any note) and the photographs under data/.catalogue-src/ (gitignored: the
client's WhatsApp batches of 7 Dec 2026 and the tiles cut out of her
"Product Price List" PDF). Output: public/img/catalogue/ (gitignored, rsynced
on deploy) and data/catalogue.json, which the /catalogue route reads.

A price is one of:
  fixed  the price of the bouquet as photographed
  from   an arrangement fee; cash, gifts or snacks inside are extra
  quote  no price on the list: priced to the customer's brief

Names carry a hash of the source so the immutable cache never serves an old
picture under a new price.
"""
import hashlib, json, subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "data/.catalogue-src"
OUT = ROOT / "public/img/catalogue"
OUT.mkdir(parents=True, exist_ok=True)
WIDTHS = (400, 800)

# Price bands for the filter, in shillings, both ends inclusive. The page
# words them in the visitor's currency.
BANDS = [
    {"slug": "under-1500", "min": 0, "max": 1500},
    {"slug": "1600-2000", "min": 1600, "max": 2000},
    {"slug": "2100-2500", "min": 2100, "max": 2500},
    {"slug": "2600-3500", "min": 2600, "max": 3500},
    {"slug": "3600-5500", "min": 3600, "max": 5500},
    {"slug": "6000-up", "min": 6000, "max": None},
]

# From the price list: ribbons can be added to any bouquet.
ADDONS = [
    {"label": "Customised ribbon", "kes": 500},
    {"label": "Plain ribbon", "kes": 300},
]


def band_for(price):
    for b in BANDS:
        if b["max"] is None or price <= b["max"]:
            return b["slug"]


def ref_for(item_id):
    # wa-040 -> W040, pdf-p04-17 -> P0417: short enough to read out on the phone.
    if item_id.startswith("wa-"):
        return "W" + item_id[3:]
    return "P" + item_id.split("-p", 1)[1].replace("-", "")


sources = json.loads((ROOT / "data/catalogue.sources.json").read_text())
written, items = set(), []
for s in sources:
    src = SRC / s["file"]
    h = hashlib.sha1(src.read_bytes()).hexdigest()[:8]
    widths = []
    for w in WIDTHS:
        dst = OUT / f"{s['id']}-{w}-{h}.webp"
        if not dst.exists():
            subprocess.run(["magick", str(src), "-auto-orient", "-strip", "-resize", f"{w}x>",
                            "-quality", "80", str(dst)], check=True, capture_output=True)
        written.add(dst.name)
        widths.append({"w": w, "src": f"/img/catalogue/{dst.name}"})
    dims = subprocess.run(["magick", "identify", "-format", "%w %h", str(OUT / widths[-1]["src"].rsplit("/", 1)[1])],
                          check=True, capture_output=True, text=True).stdout.split()
    items.append({
        "id": s["id"],
        "ref": ref_for(s["id"]),
        "price": s["price"],
        "price_kind": s["price_kind"],
        "band": band_for(s["price"]) if s["price"] else None,
        "note": s["note"],
        "source": s["source"],
        "widths": widths,
        "natural": {"w": int(dims[0]), "h": int(dims[1])},
    })

for stale in OUT.iterdir():
    if stale.name not in written:
        stale.unlink()

# Fixed prices first, cheapest to dearest; arrangement fees after; quotes last.
kind_order = {"fixed": 0, "from": 1, "quote": 2}
items.sort(key=lambda i: (kind_order[i["price_kind"]], i["price"] or 0))
(ROOT / "data/catalogue.json").write_text(json.dumps(
    {"bands": BANDS, "addons": ADDONS, "items": items}, indent=1) + "\n")
print(f"wrote data/catalogue.json: {len(items)} designs, "
      f"{sum(i['price_kind'] == 'fixed' for i in items)} priced, "
      f"{sum(i['price_kind'] == 'quote' for i in items)} on request; {len(written)} files")
