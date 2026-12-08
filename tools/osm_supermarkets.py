#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
地図データ（OpenStreetMap）から、候補駅のあたりのスーパーをまとめて取ってくる
→ data/raw/osm_supermarkets_area.json（tools/build.py が物件ごとに一番近いチェーンのスーパーを足すのに使う）

  python3 tools/osm_supermarkets.py          … 前回から6日以上たっていれば取り直す
  python3 tools/osm_supermarkets.py --force  … いつでも取り直す

・1回のリクエストで範囲全部を取る（相手のサーバーに優しく）。週1回で十分
・地図データ © OpenStreetMap contributors（ODbL）
"""

import datetime
import json
import os
import sys
import time
from urllib import parse, request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, ".."))
PLACES = os.path.join(ROOT, "data", "places.json")
OUT = os.path.join(ROOT, "data", "raw", "osm_supermarkets_area.json")
UA = "house-hunting/1.0 (personal use; https://github.com/mamoru1126/house_hunting)"
ENDPOINTS = tuple(filter(None, [os.environ.get("HH_OVERPASS")])) or (
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
)
MARGIN = 0.02        # 駅のまわりに足す範囲（緯度経度で約2km）
MAX_AGE_DAYS = 6
JST = datetime.timezone(datetime.timedelta(hours=9))


def say(msg):
    print(msg, flush=True)


def bbox_from_stations():
    try:
        with open(PLACES, encoding="utf-8") as f:
            st = json.load(f).get("stations") or {}
        pts = [pt for v in st.values() for pt in v]
    except Exception:
        pts = []
    if not pts:
        return (34.64, 135.46, 34.73, 135.56)   # 大阪の中心あたり
    lats = [p[0] for p in pts]
    lngs = [p[1] for p in pts]
    return (round(min(lats) - MARGIN, 4), round(min(lngs) - MARGIN, 4),
            round(max(lats) + MARGIN, 4), round(max(lngs) + MARGIN, 4))


def fetch(query):
    body = parse.urlencode({"data": query}).encode("utf-8")
    last = None
    for url in ENDPOINTS:
        for attempt in range(2):
            try:
                req = request.Request(url, data=body, headers={
                    "User-Agent": UA, "Accept": "application/json",
                    "Content-Type": "application/x-www-form-urlencoded"})
                with request.urlopen(req, timeout=120) as r:
                    return json.loads(r.read().decode("utf-8")), url
            except Exception as e:
                last = "%s：%s" % (url.split("/")[2], e)
                say("   読めへんかった（%s）" % last)
                time.sleep(10 * (attempt + 1))
    raise RuntimeError(last or "読めへんかった")


def main():
    force = "--force" in sys.argv
    if not force and os.path.exists(OUT):
        age = (time.time() - os.path.getmtime(OUT)) / 86400.0
        try:
            with open(OUT, encoding="utf-8") as f:
                old = json.load(f)
            fetched = datetime.datetime.fromisoformat(old.get("fetchedAt"))
            age = (datetime.datetime.now(JST) - fetched).total_seconds() / 86400.0
        except Exception:
            pass
        if age < MAX_AGE_DAYS:
            say("地図データのスーパー：前回から%.1f日なので取り直さへん" % age)
            return
    s, w, n, e = bbox_from_stations()
    query = '[out:json][timeout:90];nwr["shop"="supermarket"](%s,%s,%s,%s);out center tags;' % (s, w, n, e)
    say("地図データ（OpenStreetMap）からスーパーを取ってくる（範囲 %s,%s〜%s,%s）" % (s, w, n, e))
    try:
        res, used = fetch(query)
    except RuntimeError as err:
        say("取れへんかった。前回のデータのまま（%s）" % err)
        sys.exit(2)
    stores = []
    for el in res.get("elements") or []:
        c = el.get("center") or el
        if "lat" not in c:
            continue
        tags = el.get("tags") or {}
        name = tags.get("name:ja") or tags.get("name") or ""
        brand = tags.get("brand:ja") or tags.get("brand") or ""
        if not name and not brand:
            continue
        stores.append({"name": name or brand, "brand": brand, "lat": round(c["lat"], 6), "lng": round(c["lon"], 6),
                       "osm": "%s/%s" % (el.get("type"), el.get("id"))})
    stores.sort(key=lambda x: (x["lat"], x["lng"]))
    if not stores:
        say("1件も取れへんかった。前回のデータのまま")
        sys.exit(2)
    payload = {
        "note": "候補駅のあたりのスーパー（shop=supermarket）。tools/osm_supermarkets.py が作る",
        "attribution": "© OpenStreetMap contributors（ODbL）",
        "fetchedAt": datetime.datetime.now(JST).strftime("%Y-%m-%dT%H:%M:%S+09:00"),
        "bbox": [s, w, n, e],
        "server": used.split("/")[2],
        "stores": stores,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT + ".tmp", "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=1)
        f.write("\n")
    os.replace(OUT + ".tmp", OUT)
    say("書き出した：data/raw/osm_supermarkets_area.json（%d店）" % len(stores))


if __name__ == "__main__":
    main()
