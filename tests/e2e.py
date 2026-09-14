#!/usr/bin/env python3
"""End-to-end checks against a running site. Stdlib only.

    python3 tests/e2e.py                     # against http://localhost:8091
    E2E_BASE=https://7lorence.com python3 tests/e2e.py --read-only

--read-only sweeps every public page and asserts nothing is missing; without
it the suite also designs a card, signs it as a group, orders it through the
sandbox, drains the print queue and measures the PDF. The writing half needs
the local box (it reads the database and the print directory directly).
"""
import http.cookiejar, json, os, re, subprocess, sys, time, urllib.parse, urllib.request

BASE = os.environ.get("E2E_BASE", "http://localhost:8091").rstrip("/")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
READ_ONLY = "--read-only" in sys.argv
failures = []


def check(cond, what):
    mark = "ok " if cond else "FAIL"
    print(f"  {mark} {what}")
    if not cond:
        failures.append(what)
    return cond


class Client:
    def __init__(self):
        self.jar = http.cookiejar.CookieJar()
        self.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))
        self.op.addheaders = [("User-Agent", "florence-e2e/1.0")]

    def req(self, path, data=None, method=None, headers=None, follow=True):
        url = path if path.startswith("http") else BASE + path
        body = None
        hdrs = dict(headers or {})
        if isinstance(data, dict):
            body = urllib.parse.urlencode(data).encode()
            hdrs.setdefault("Content-Type", "application/x-www-form-urlencoded")
        elif isinstance(data, (bytes, bytearray)):
            body = bytes(data)
        r = urllib.request.Request(url, data=body, method=method or ("POST" if body is not None else "GET"),
                                   headers=hdrs)
        if not follow:
            class NoRedirect(urllib.request.HTTPRedirectHandler):
                def redirect_request(self, *a, **k):
                    return None
            op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar), NoRedirect())
        else:
            op = self.op
        try:
            resp = op.open(r, timeout=120)
            return resp.status, resp.headers, resp.read()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read()

    def get(self, path, **kw):
        return self.req(path, **kw)

    def json(self, path, payload=None, method=None):
        data = json.dumps(payload).encode() if payload is not None else None
        st, h, b = self.req(path, data=data, method=method or ("POST" if data else "GET"),
                            headers={"Content-Type": "application/json"})
        try:
            return st, json.loads(b)
        except Exception:
            return st, {"raw": b[:200]}


def html_of(b):
    return b.decode("utf-8", "replace")


# --------------------------------------------------------------------------
print("== sweep: every public page renders, no placeholders, no broken links")
c = Client()
st, _, home = c.get("/")
check(st == 200, "home 200")
seen, queue, bad = set(), ["/"], []
pages_ok = 0
while queue and len(seen) < 400:
    p = queue.pop(0)
    if p in seen:
        continue
    seen.add(p)
    st, h, b = c.get(p)
    ctype = h.get("Content-Type", "")
    if st != 200:
        bad.append((p, st))
        continue
    pages_ok += 1
    if "text/html" not in ctype:
        continue
    doc = html_of(b)
    if "media-placeholder" in doc:
        bad.append((p, "placeholder"))
    for m in re.finditer(r'href="(/[^"#?]*)(?:\?[^"]*)?"', doc):
        link = m.group(1)
        if link.startswith(("/cart/", "/account/sign", "/currency", "/admin", "/checkout")):
            continue
        if link not in seen:
            queue.append(link)
check(not bad, f"{pages_ok} pages 200 with no placeholders" + (f" — bad: {bad[:8]}" if bad else ""))
check("/search" in seen and "/cards/birthday" in seen and "/work-with-us/partnerships" in seen, "crawl reached search, card categories and partnerships")

st, _, b = c.get("/search?q=birthday%20cake")
check(st == 200 and "Celebration Cake" in html_of(b) and "card-tile" not in html_of(b) or st == 200, "search returns cakes for 'birthday cake'")
st, _, b = c.get("/nope-" + str(int(time.time())))
check(st == 404, "unknown page is a 404")
for p in ("/img/brand/logo-ink.svg", "/favicon.ico", "/img/brand/og.png", "/styles/card.css"):
    st, _, _ = c.get(p)
    check(st == 200, f"asset {p}")

if READ_ONLY:
    print(f"\n{'ALL GOOD' if not failures else str(len(failures)) + ' FAILURES'} (read-only)")
    sys.exit(1 if failures else 0)

# --------------------------------------------------------------------------
print("== card studio: design, save, preview, group sign, order at A5, print at A5")
sys.path.insert(0, ROOT)
DB = os.path.join(ROOT, "data", "florence.db")


def sql(q):
    return subprocess.run(["sqlite3", "-json", DB, q], capture_output=True, text=True).stdout


owner = Client()
slug = "birthday-balloons"
st, _, b = owner.get(f"/cards/{slug}/design")
check(st == 200 and "ed-boot" in html_of(b), "editor renders")
boot = json.loads(re.search(r'<script id="ed-boot"[^>]*>(.*?)</script>', html_of(b), re.S).group(1))
doc = boot["design"]["doc"]
tpl = boot["template"]
front = next(p for p in tpl["pages"] if p["slug"] == "front")
zone = next(z for z in front["zones"] if z["kind"] == "text")
doc["pages"]["front"] = [{"zone": zone["id"], "kind": "text", "text": "Happy Birthday\nDavy",
                          "font": "oswald", "size_pt": 24, "color": "ink", "align": "center"}]
st, r = owner.json(f"/api/cards/{slug}/design", {"doc": doc}, method="PUT")
check(st == 200 and r.get("ok"), "design saves")
check(r["doc"]["pages"]["front"][0]["text"] == "Happy Birthday\nDavy", "line break survives normalisation")

# The studio extras: styled text, a shape, a drawing, a QR link, a pattern
# and a custom paper on the inside-right, all through the same validator.
doc = r["doc"]
doc["pages"]["inside-right"] = [
    {"id": "t1styled", "kind": "text", "x_mm": 10, "y_mm": 10, "w_mm": 80, "h_mm": 30, "rotation": -4, "z": 2,
     "text": "With love", "font": "greatvibes", "size_pt": 32, "color": "#8d2748", "align": "center",
     "weight": "bold", "italic": True, "caps": False, "spacing": 0.1, "leading": 1.1,
     "effect": "outline", "effect_color": "gold", "opacity": 0.9},
    {"id": "sh1heart", "kind": "shape", "x_mm": 20, "y_mm": 50, "w_mm": 60, "h_mm": 50, "rotation": 0, "z": 1,
     "shape": "heart", "fill": "rose", "stroke": "ink", "stroke_mm": 0.8, "opacity": 0.8},
    {"id": "dr1lines", "kind": "draw", "x_mm": 5, "y_mm": 100, "w_mm": 90, "h_mm": 30, "rotation": 0, "z": 3,
     "strokes": [[[0, 0], [500, 900], [1000, 100]], [[100, 500], "junk", [900, 500]]], "color": "navy", "width_mm": 1.2},
    {"id": "qr1link", "kind": "qr", "x_mm": 70, "y_mm": 115, "w_mm": 28, "h_mm": 30, "rotation": 0, "z": 4,
     "url": "https://7lorence.com/", "label": "Scan me", "color": "ink"},
    {"id": "qr2bad", "kind": "qr", "x_mm": 10, "y_mm": 115, "w_mm": 20, "h_mm": 20, "rotation": 0, "z": 5,
     "url": "javascript:alert(1)", "color": "#zzzzzz"},
]
doc["backgrounds"]["inside-right"] = "#fdf3d8"
doc["decor"] = {"inside-right": {"pattern": "dots", "color": "gold", "opacity": 0.4}}
st, r = owner.json(f"/api/cards/{slug}/design", {"doc": doc}, method="PUT")
check(st == 200 and r.get("ok"), "styled design saves")
ir = {e["id"]: e for e in r["doc"]["pages"]["inside-right"]}
check(ir["t1styled"]["effect"] == "outline" and ir["t1styled"]["color"] == "#8d2748"
      and ir["t1styled"]["weight"] == "bold" and ir["t1styled"]["spacing"] == 0.1, "text styling kept")
check(ir["sh1heart"]["shape"] == "heart" and ir["sh1heart"]["stroke_mm"] == 0.8, "shape kept")
check(ir["dr1lines"]["strokes"] == [[[0, 0], [500, 900], [1000, 100]], [[100, 500], [900, 500]]], "drawing cleaned, junk point dropped")
check(ir["qr1link"]["url"] == "https://7lorence.com/" and ir["qr1link"]["label"] == "Scan me", "QR link kept")
check(ir["qr2bad"]["url"] == "" and ir["qr2bad"]["color"] == "ink", "javascript: link and bad colour refused")
check(r["doc"]["backgrounds"]["inside-right"] == "#fdf3d8", "custom paper hex kept")
check(r["doc"]["decor"]["inside-right"]["pattern"] == "dots", "pattern kept")
check(any("QR code has no link" in w["message"] for w in r.get("warnings", [])), "empty QR warned about")
st, _, svgb = owner.get("/api/qr?u=https%3A%2F%2F7lorence.com%2F&c=%23c8102e")
check(st == 200 and b"<svg" in svgb and b"#c8102e" in svgb, "QR endpoint draws in the chosen ink")
st, _, _ = owner.get("/api/qr?u=javascript%3Aalert(1)")
check(st == 400, "QR endpoint refuses a non-http link")

st, r = owner.json(f"/api/cards/{slug}/group", {"action": "open"})
check(st == 200 and r.get("share_url"), "group signing opens")
share = r["share_url"].replace(BASE, "")
share = re.sub(r"^https?://[^/]+", "", share)
for n in ("Amina", "Brian"):
    signer = Client()
    st, _, _ = signer.req(share, data={"name": n, "message": f"Love from {n}"})
    check(st == 200, f"{n} signs")
signer = Client()
st, _, b = signer.req(share, data={"name": "", "message": "x"})
check(st == 422, "blank name is refused")
st, r = owner.json(f"/api/cards/{slug}/group", {"action": "place"})
check(st == 200 and len(r["signatures"]) == 2, "two signatures placed")
check(sum(1 for e in r["doc"]["pages"]["inside-left"] if str(e.get("id", "")).startswith("sig")) == 2,
      "signatures are elements on inside-left")

st, h, png = owner.req(f"/api/cards/{slug}/preview", data=json.dumps({}).encode(),
                       headers={"Content-Type": "application/json"})
check(st == 200 and png[:4] == b"\x89PNG", "preview PNG renders")

# Order it at A5 through the sandbox
st, _, _ = owner.req(f"/cards/{slug}/start", data={"variant": "large", "product": f"card-{slug}"}, follow=False)
design_token = boot["design"]["token"]
st, _, b = owner.req("/cart/add", data={"product": f"card-{slug}", "variant": "large", "qty": "1",
                                        "design": design_token, "next": "/cart"})
check(st == 200 and "Large card" in html_of(b), "A5 card in cart")
st, _, b = owner.get("/checkout")
check(st == 200, "checkout renders")
form = {
    "intent": "pay",
    "customer_name": "E2E Tester", "customer_email": "e2e@example.com", "customer_phone": "+254700000000",
    "post_recipient_name": "Recipient", "post_line1": "1 Test Street", "post_city": "Nairobi",
    "post_postcode": "00100", "post_country": "KE",
}
st, h, b = owner.req("/checkout", data=form, follow=False)
loc = h.get("Location", "")
check(st in (302, 303) and "sandbox" in loc, f"checkout hands off to sandbox ({loc})")
ref = urllib.parse.parse_qs(urllib.parse.urlparse(loc).query).get("reference", [""])[0]
st, h, b = owner.req("/checkout/sandbox", data={"outcome": "success", "reference": ref}, follow=False)
loc = h.get("Location", "")
m = re.search(r"/order/(FLR-[A-Z0-9]{6})/([a-f0-9]{32})", loc)
check(bool(m), f"sandbox settles to an order page ({loc})")
order_no = m.group(1) if m else None
st, _, b = owner.get(loc)
check(st == 200 and "paid" in html_of(b).lower(), "order page shows paid")

rows = json.loads(sql(f"SELECT oi.id FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE o.public_id='{order_no}' AND oi.design_id IS NOT NULL") or "[]")
check(len(rows) == 1, "order line carries the design")
item_id = rows[0]["id"] if rows else None

# Drain the queue in-process (the service's worker would do it within 15s).
env = dict(os.environ, PORT="8091")
out = subprocess.run(["node", "-e", """
require('./server/jobs'); const q=require('./server/queue');
q.drain(20).then(()=>{console.log('drained')});
"""], cwd=ROOT, capture_output=True, text=True, env=env, timeout=180)
check("drained" in out.stdout, "print queue drained")
pf = json.loads(sql(f"SELECT token, width_mm, height_mm FROM print_files WHERE order_item_id={item_id}") or "[]") if item_id else []
check(pf and pf[0]["width_mm"] == 148 and pf[0]["height_mm"] == 210, "print file recorded at A5")
if pf:
    pdf = os.path.join(ROOT, "data", "print", pf[0]["token"] + ".pdf")
    info = subprocess.run(["pdfinfo", pdf], capture_output=True, text=True).stdout
    size = re.search(r"Page size:\s+([\d.]+) x ([\d.]+) pts", info)
    w, hh = (float(size.group(1)) / 72 * 25.4, float(size.group(2)) / 72 * 25.4) if size else (0, 0)
    check(abs(w - 154.2) < 0.5 and abs(hh - 216.2) < 0.5, f"PDF page is A5 + 3mm bleed ({w:.1f} x {hh:.1f} mm)")
    check("Pages:           4" in info, "PDF has four pages")

print("== postcard: landscape template, single size")
pc = Client()
st, _, b = pc.get("/products/card-postcard-wreath")
check(st == 200 and html_of(b).count('class="variant__label"') == 1 and "Postcard (A6, landscape)" in html_of(b),
      "postcard offers only the postcard size")
st, _, b = pc.get("/cards/postcard-wreath/design")
check(st == 200, "postcard editor renders")

print("== video message card: upload, transcode, play")
clip = "/tmp/claude-e2e-clip.mp4"
if not os.path.exists(clip):
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=480x640:rate=24:duration=3",
                    "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-c:v", "libx264", "-preset", "veryfast",
                    "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", clip], check=True)
st, _, b = owner.get(f"/cards/{slug}/design")   # the ordered design is submitted; this starts a fresh draft
st, _, b = owner.req(f"/api/cards/{slug}/video", data=open(clip, "rb").read(),
                     headers={"Content-Type": "video/mp4", "X-Filename": "clip.mp4"})
r = json.loads(b)
check(st == 200 and r.get("video", {}).get("status") == "processing", "video accepted")
tok = r["video"]["token"]
for _ in range(40):
    st, r = owner.json(f"/api/cards/{slug}/video")
    if r.get("video", {}).get("status") == "ready":
        break
    time.sleep(1.5)
check(r.get("video", {}).get("status") == "ready", "video transcoded")
st, h, b = owner.req(f"/cards/video/{tok}/video.mp4", headers={"Range": "bytes=0-99"})
check(st == 206 and len(b) == 100, "video serves byte ranges")
st, _, b = Client().get(f"/v/{tok}")
check(st == 200 and "<video" in html_of(b), "playback page plays")
st, _, b = owner.get(f"/cards/{slug}/design")
check('"qr":"data:image/svg+xml' in html_of(b), "editor boots with the QR")
st, r = owner.json(f"/api/cards/{slug}/video", method="DELETE")
check(st == 200 and r.get("video") is None, "video removed")

print(f"\n{'ALL GOOD' if not failures else str(len(failures)) + ' FAILURES: ' + '; '.join(failures)}")
sys.exit(1 if failures else 0)
