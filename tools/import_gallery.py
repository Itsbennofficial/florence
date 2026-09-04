#!/usr/bin/env python3
"""Import the client's gallery folder into the site: slugged, resized images + a catalog seed."""
import json, re, subprocess, sys, unicodedata
from pathlib import Path

SRC = Path("/home/user/florence gallery")
DST = Path("/home/user/florence-site")
IMG = DST / "public/img"

def slug(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode()
    return re.sub(r"-+", "-", re.sub(r"[^a-z0-9]+", "-", s.lower())).strip("-")

def parse_index(text):
    """INDEX.md -> [{collection, title, tag, variants:[{label,amount}], folder, files}]"""
    items, collection = [], None
    cur = None
    for line in text.splitlines():
        m = re.match(r"^## (.+)$", line)
        if m:
            collection = m.group(1).strip()
            continue
        m = re.match(r"^- \*\*(.+?)\*\* _(.+?)_$", line)
        if m:
            cur = {"collection": collection, "title": m.group(1).strip(),
                   "tag": m.group(2).strip(), "variants": [], "folder": None, "files": []}
            items.append(cur)
            continue
        if cur is None:
            continue
        m = re.match(r"^\s+- Price: (.+)$", line)
        if m:
            for part in m.group(1).split(", "):
                pm = re.match(r"^(.+?): Ksh ([\d,]+)$", part.strip())
                if pm:
                    cur["variants"].append({"label": pm.group(1).strip(),
                                            "amount": int(pm.group(2).replace(",", ""))})
            continue
        m = re.match(r"^\s+- Folder: `(.+)`$", line)
        if m:
            cur["folder"] = m.group(1)
            continue
        m = re.match(r"^\s+- Files: (.+)$", line)
        if m:
            cur["files"] = [f.strip() for f in m.group(1).split(", ")]
    return [i for i in items if i["folder"] and i["variants"]]

def render(src: Path, out_base: Path, widths=(600, 1000, 1600)):
    """Write <out_base>-<w>.webp for each width; return the manifest entry."""
    out_base.parent.mkdir(parents=True, exist_ok=True)
    made = []
    for w in widths:
        out = out_base.with_name(f"{out_base.name}-{w}.webp")
        subprocess.run(["magick", str(src), "-auto-orient", "-strip",
                        "-resize", f"{w}x{w}>", "-quality", "82", str(out)],
                       check=True, capture_output=True)
        made.append({"w": w, "src": "/" + str(out.relative_to(DST / "public"))})
    probe = subprocess.run(["identify", "-format", "%w %h", str(src)],
                           capture_output=True, text=True, check=True).stdout.split()
    return {"widths": made, "natural": {"w": int(probe[0]), "h": int(probe[1])}}

def main():
    items = parse_index((SRC / "INDEX.md").read_text(encoding="utf-8"))
    catalog = []
    for it in items:
        s = slug(it["title"])
        folder = SRC / it["folder"]
        images = []
        for n, fname in enumerate(it["files"], 1):
            f = folder / fname
            if not f.exists():
                print(f"  ! missing {f}", file=sys.stderr)
                continue
            images.append(render(f, IMG / "products" / s / f"{n:02d}"))
        catalog.append({
            "slug": s,
            "title": it["title"],
            "tag": it["tag"],
            "collection": slug(it["collection"]),
            "collection_title": it["collection"],
            "variants": [{"id": slug(v["label"]), "label": v["label"], "kes": v["amount"]}
                         for v in it["variants"]],
            "images": images,
        })
        print(f"  {s}: {len(images)} images, {len(it['variants'])} variants")

    # Instagram gallery -> UGC carousel
    ugc = []
    for n, f in enumerate(sorted((SRC / "Instagram Gallery (raw, unpriced)").iterdir()), 1):
        if f.suffix.lower() in (".jpg", ".jpeg", ".webp", ".png"):
            ugc.append(render(f, IMG / "gallery" / f"ig-{n:02d}", widths=(600, 1000)))
    print(f"  gallery: {len(ugc)} images")

    # Videos -> web mp4 + poster
    videos = []
    for n, f in enumerate(sorted((SRC / "Videos").glob("*.mp4")), 1):
        out = IMG / "video" / f"clip-{n:02d}.mp4"
        poster = IMG / "video" / f"clip-{n:02d}.jpg"
        out.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["ffmpeg", "-y", "-i", str(f), "-vf", "scale=-2:720",
                        "-c:v", "libx264", "-crf", "26", "-preset", "medium",
                        "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", str(out)],
                       check=True, capture_output=True)
        subprocess.run(["ffmpeg", "-y", "-i", str(out), "-vframes", "1", "-q:v", "4", str(poster)],
                       check=True, capture_output=True)
        videos.append({"src": "/img/video/" + out.name, "poster": "/img/video/" + poster.name,
                       "title": f.stem})
    print(f"  video: {len(videos)} clips")

    seed = {"products": catalog, "gallery": ugc, "videos": videos}
    (DST / "data/catalog.seed.json").write_text(json.dumps(seed, indent=2), encoding="utf-8")
    print(f"\nwrote data/catalog.seed.json — {len(catalog)} products")

main()
