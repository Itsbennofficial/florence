#!/usr/bin/env python3
"""Screenshot pages of the running site, waiting for images to actually decode.

    python3 tools/shot.py <out-prefix> <width> <path> [<path> ...]
    python3 tools/shot.py top 1440 / /cards           # full page, up to 8000px
    python3 tools/shot.py hdr 1440 /:0:320            # path:clipY:clipH

Chrome's own --screenshot with --virtual-time-budget fires before webp decodes
and produced blank heroes during this build. This scrolls the page to trigger
lazy loads, waits on every image, then captures. Widths under 500 switch on
mobile emulation at 2x, which is the only way headless Chrome honours the
viewport meta tag.

Set SHOT_BASE to point at another origin (the live site, say). SHOT_JS is
evaluated on each page after it settles and before the capture — for opening
a menu or focusing a field that only shows on interaction. SHOT_COOKIE sets
cookies ("name=value;name2=value2") for pages behind a session.
"""
import asyncio, base64, json, os, shutil, signal, subprocess, sys, tempfile, time, urllib.request
import websockets

PORT = int(os.environ.get("SHOT_PORT", "9450"))
BASE = os.environ.get("SHOT_BASE", "http://localhost:8091")


def main():
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    prefix, width, specs = sys.argv[1], int(sys.argv[2]), sys.argv[3:]

    # A crashed earlier run leaves its Chrome holding the port, and the next
    # run would silently attach to that stale browser.
    subprocess.run(["pkill", "-f", f"remote-debugging-port={PORT}"], capture_output=True)
    time.sleep(0.5)
    profile = tempfile.mkdtemp(prefix="shot-")
    proc = subprocess.Popen(
        ["google-chrome", "--headless", "--disable-gpu", "--no-sandbox",
         f"--remote-debugging-port={PORT}", "--hide-scrollbars",
         f"--user-data-dir={profile}", "about:blank"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    tabs = None
    for _ in range(80):
        try:
            tabs = json.load(urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json/list"))
            break
        except Exception:
            time.sleep(0.25)
    ws = [t for t in tabs if t["type"] == "page"][0]["webSocketDebuggerUrl"]

    async def run():
        async with websockets.connect(ws, max_size=None) as c:
            n = 0

            async def send(m, p=None):
                nonlocal n
                n += 1
                await c.send(json.dumps({"id": n, "method": m, "params": p or {}}))
                while True:
                    r = json.loads(await c.recv())
                    if r.get("id") == n:
                        return r.get("result", {})

            async def ev(e):
                r = await send("Runtime.evaluate",
                               {"expression": e, "returnByValue": True, "awaitPromise": True})
                if r.get("exceptionDetails"):
                    return {"err": str(r["exceptionDetails"])[:300]}
                return r["result"].get("value")

            await send("Page.enable"); await send("Runtime.enable"); await send("Network.enable")
            await send("Network.setCacheDisabled", {"cacheDisabled": True})
            # SHOT_COOKIE="name=value;name2=value2" — for pages behind a session
            # or a design cookie.
            for pair in filter(None, os.environ.get("SHOT_COOKIE", "").split(";")):
                name, _, value = pair.strip().partition("=")
                from urllib.parse import urlparse
                await send("Network.setCookie", {"name": name, "value": value,
                                                 "url": BASE, "domain": urlparse(BASE).hostname})
            mobile = width < 500
            await send("Emulation.setDeviceMetricsOverride",
                       {"width": width, "height": 900,
                        "deviceScaleFactor": 2 if mobile else 1, "mobile": mobile})

            for spec in specs:
                parts = spec.split(":")
                path = parts[0]
                clip_y = int(parts[1]) if len(parts) > 1 else 0
                clip_h = int(parts[2]) if len(parts) > 2 else 0
                await send("Page.navigate", {"url": BASE + path})
                await asyncio.sleep(1.6)
                # Only scroll as far as the clip needs: the home page is 5000px
                # of photography and video, and walking all of it just to
                # capture the header is what timed earlier runs out.
                limit = (clip_y + clip_h) if clip_h else 8000
                # A remote origin needs longer than the local one: a page of
                # photography over TLS from another continent takes seconds.
                img_wait = int(os.environ.get("SHOT_IMG_WAIT", "4000" if "localhost" in BASE else "20000"))
                await ev(f"""(async () => {{
                  const h = Math.min(document.documentElement.scrollHeight, {limit});
                  for (let y = 0; y < h; y += window.innerHeight) {{
                    window.scrollTo(0, y); await new Promise(r => setTimeout(r, 60));
                  }}
                  window.scrollTo(0, 0);
                  const imgs = [...document.images].filter(i => !i.complete
                    && i.getBoundingClientRect().top + scrollY < h + 900);
                  await Promise.all(imgs.map(i => new Promise(r => {{
                    i.onload = i.onerror = r; setTimeout(r, {img_wait}); }})));
                  await new Promise(r => setTimeout(r, 400));
                  return 1;
                }})()""")
                if os.environ.get("SHOT_JS"):
                    # Wrapped so the snippet can await (a panel opening, a fetch).
                    r = await ev("(async () => {" + os.environ["SHOT_JS"] + "})()")
                    if isinstance(r, dict) and r.get("err"):
                        print("  SHOT_JS:", r["err"])
                    elif r not in (None, 1, True):
                        print("  SHOT_JS:", r)
                    await asyncio.sleep(0.5)
                full = await ev("document.documentElement.scrollHeight")
                broken = await ev("[...document.images].filter(i=>i.complete&&!i.naturalWidth).length")
                h = clip_h or min(full, 8000)
                r = await send("Page.captureScreenshot",
                               {"clip": {"x": 0, "y": clip_y, "width": width,
                                         "height": h, "scale": 1},
                                "captureBeyondViewport": True})
                name = (path.strip("/").replace("/", "-").split("?")[0] or "home")
                out = f"{prefix}-{name}.png"
                open(out, "wb").write(base64.b64decode(r["data"]))
                print(f"  {out:40} {width}x{h}  page={full}  broken-img={broken}")

    try:
        asyncio.run(run())
    finally:
        proc.send_signal(signal.SIGTERM)
        shutil.rmtree(profile, ignore_errors=True)


main()
