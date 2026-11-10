#!/usr/bin/env python3
"""
Product photos from Wikimedia Commons — ONLY files whose licence is CC0 or Public Domain (no attribution needed;
sources are still recorded in apps/web/public/images/products/LICENSES.md).
Phase 1 (no chosen.json): search, download candidate thumbnails, build contact sheets for review.
Phase 2 (chosen.json present): download the chosen files, save as WebP in apps/web/public/images/products/.
Run by .github/workflows/product-photos.yml (the CI runner has internet access).
"""
import io, json, os, re, sys, time, urllib.parse, urllib.request
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
UA = "RamsFreshBasket-product-photos/1.0 (https://github.com/lakhans8833/Fresh-basket)"
API = "https://commons.wikimedia.org/w/api.php"

QUERIES = {
  "daily-sabzi-combo": ["indian vegetables", "vegetable market", "fresh vegetables"],
  "bathua": ["bathua", "chenopodium album", "lambs quarters greens"],
  "bottle-gourd": ["bottle gourd", "lauki", "calabash vegetable"],
  "gwar-phali": ["cluster beans", "guar beans", "gawar"],
  "chana-sprouts": ["sprouted chickpeas", "chickpea sprouts", "sprouted chana"],
  "sarson-saag": ["mustard greens", "sarson saag", "mustard leaves"],
  "parwal": ["pointed gourd", "parwal", "parval"],
}
BAD = re.compile(r"Yunus|Chief Adviser|steak|curry|Cat\.jpg|Lindman|Sturm|Kasvitieteen|seeds \(|Everything for the garden|Museo Egizio|"
                 r"Balthasar|Woman|Hammer|Fabrication|argyrosperma|plants|Risso|Volkamer|Ferrari|Cheesecake|canned|Poppy|Pork|dried plum|"
                 r"With Aaloo|freeze-dried|Cooked|Punjabi|painting|drawing|illustration|herbarium|Köhler|botanical|tree\.jpg|flower", re.I)

def get(url, binary=False):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                data = r.read()
                return data if binary else json.loads(data)
        except Exception as e:
            if attempt == 3: raise
            time.sleep(3 * (attempt + 1))

def search(q, width=800):
    p = {"action": "query", "format": "json", "generator": "search", "gsrsearch": f"{q} filetype:bitmap", "gsrnamespace": "6",
         "gsrlimit": "40", "prop": "imageinfo", "iiprop": "url|size|extmetadata|mime", "iiurlwidth": str(width)}
    j = get(API + "?" + urllib.parse.urlencode(p))
    out = []
    for page in sorted((j.get("query") or {}).get("pages", {}).values(), key=lambda x: x.get("index", 0)):
        ii = (page.get("imageinfo") or [{}])[0]; m = ii.get("extmetadata") or {}
        lid = (m.get("License") or {}).get("value", ""); lic = (m.get("LicenseShortName") or {}).get("value", "").strip()
        if not (re.match(r"^(pd|cc0)", lid, re.I) or re.search(r"public domain|^cc0", lic, re.I)): continue
        if not re.search(r"jpeg|png|webp", ii.get("mime", "")) or ii.get("width", 0) < 600 or ii.get("height", 0) < 400: continue
        t = page["title"].replace("File:", "")
        if BAD.search(t): continue
        artist = re.sub(r"<[^>]+>", "", (m.get("Artist") or {}).get("value", "")).strip()
        out.append({"title": t, "license": lic or lid, "artist": artist[:120], "page": ii.get("descriptionurl"), "thumb": ii.get("thumburl")})
    return out

def openverse(q):
    p = {"q": q, "license": "cc0,pdm", "page_size": "20", "mature": "false"}
    j = get("https://api.openverse.org/v1/images/?" + urllib.parse.urlencode(p))
    out = []
    for r in j.get("results", []):
        if (r.get("width") or 0) and (r.get("width") < 600 or (r.get("height") or 0) < 400): continue
        if BAD.search(r.get("title") or ""): continue
        out.append({"title": (r.get("title") or r["id"])[:120], "license": "CC0" if r.get("license") == "cc0" else "Public domain",
                    "artist": (r.get("creator") or "")[:120], "page": r.get("foreign_landing_url") or r.get("url"),
                    "thumb": r.get("thumbnail") or r.get("url"), "full": r.get("url"), "src": r.get("source")})
    return out

def phase1():
    cand = {}
    for slug, qs in QUERIES.items():
        seen, lst = set(), []
        for q in qs:
            for fn in (search, openverse):
                try:
                    for x in fn(q):
                        if x["title"] not in seen and len(lst) < 10: seen.add(x["title"]); lst.append(x)
                except Exception as e:
                    print(f"::warning::search failed {slug} {q} {fn.__name__}: {e}")
            time.sleep(0.5)
        cand[slug] = lst
        print(f"::notice::{slug}: {len(lst)} candidates")
    tiles = []
    for slug, lst in cand.items():
        for i, x in enumerate(lst):
            try:
                im = Image.open(io.BytesIO(get(x["thumb"], True))).convert("RGB")
                im.thumbnail((300, 225)); tiles.append((f"{slug} {i}", im))
            except Exception as e:
                print("download failed", slug, i, e, file=sys.stderr)
            time.sleep(0.3)
    os.makedirs(os.path.join(HERE, "review"), exist_ok=True)
    per, cols, tw, th = 30, 5, 300, 250
    for s in range(0, len(tiles), per):
        chunk = tiles[s:s + per]; rows = (len(chunk) + cols - 1) // cols
        sheet = Image.new("RGB", (cols * tw, rows * th), "white"); d = ImageDraw.Draw(sheet)
        for k, (label, im) in enumerate(chunk):
            x, y = (k % cols) * tw, (k // cols) * th
            sheet.paste(im, (x + (tw - im.width) // 2, y)); d.rectangle([x, y + 226, x + tw, y + th], fill="white"); d.text((x + 6, y + 230), label, fill="black")
        sheet.save(os.path.join(HERE, "review", f"sheet-{s // per + 1}.jpg"), quality=80)
    json.dump(cand, open(os.path.join(HERE, "review", "candidates.json"), "w"), indent=1, ensure_ascii=False)

def phase2(chosen):
    cand = json.load(open(os.path.join(HERE, "review", "candidates.json")))
    out_dir = os.path.join(HERE, "../../apps/web/public/images/products"); os.makedirs(out_dir, exist_ok=True)
    lic = os.path.join(out_dir, "LICENSES.md")
    lines = open(lic).read().rstrip("\n").split("\n")
    for slug, i in chosen.items():
        x = cand[slug][i]
        thumb = x.get("full") or (re.sub(r"/\d+px-", "/1200px-", x["thumb"]) if "/thumb/" in x["thumb"] else x["thumb"])
        try: data = get(thumb, True)
        except Exception: data = get(x["thumb"], True)
        im = Image.open(io.BytesIO(data)).convert("RGB"); im.thumbnail((1000, 1000))
        im.save(os.path.join(out_dir, f"{slug}.webp"), "WEBP", quality=82, method=6)
        lines.append(f"| `{slug}.webp` | [{x['title']}]({x['page']}) | {x['license']} | {x['artist'] or '—'} |")
        print("saved", slug, im.size)
    open(lic, "w").write("\n".join(lines) + "\n")

if __name__ == "__main__":
    cf = os.path.join(HERE, "chosen.json")
    phase2(json.load(open(cf))) if os.path.exists(cf) else phase1()
