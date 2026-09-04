#!/usr/bin/env python3
"""Render the hero as two deliberate crops: a 3:2 wide one for desktop and a
4:5 tall one for phones. object-fit alone can't do this — a centre crop of a
4032px-tall portrait lands on the table, not the bouquet."""
import json, subprocess
from pathlib import Path

SRC = Path("/home/user/florence gallery/Gallery Edit/Sunset Ember - Ksh 4,200/"
           "586669446_17934883422108076_2292063592221316658_n.jpg")
OUT = Path("/home/user/florence-site/public/img/hero")
OUT.mkdir(parents=True, exist_ok=True)

# Source is 2268x4032. The bouquet sits at roughly 40% of the height, so both
# crops are pulled up from centre to keep it in frame.
CROPS = {
    "wide": ("2268x1512+0+857", (1200, 1800, 2268)),   # 3:2
    "tall": ("2268x2835+0+300", (600, 900, 1400)),     # 4:5
}

manifest = {}
for name, (crop, widths) in CROPS.items():
    entries = []
    for w in widths:
        dst = OUT / f"hero-{name}-{w}.webp"
        subprocess.run(["magick", str(SRC), "-auto-orient", "-strip",
                        "-crop", crop, "+repage",
                        "-resize", f"{w}x", "-quality", "84", str(dst)],
                       check=True, capture_output=True)
        entries.append({"w": w, "src": f"/img/hero/{dst.name}"})
        print(f"  {dst.name}")
    manifest[name] = entries

Path("/home/user/florence-site/data/hero.json").write_text(json.dumps(manifest, indent=2))
print("wrote data/hero.json")
