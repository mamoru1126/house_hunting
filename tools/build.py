#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
集めた物件（data/raw/homes.json・data/raw/suumo.json）から、サイトのデータを作る。

  python3 tools/build.py            … data/properties.json と data/places.json を作り直す
  python3 tools/build.py --dry-run  … 書き込まずに結果だけ表示

・同じ部屋は1件にまとめる（HOME'S を優先。住所の丁目か建物名・階・広さで判定）
・浴室乾燥機あり → 一覧（properties）
・浴室乾燥機の記載なし → ほかの条件がそろっている部屋だけ「外した物件」（excluded）
・詳しいページをまだ見ていない部屋 → 出さない（次回以降に確認）
・前と同じ部屋は前と同じ id を使う（「気になる」の印が消えないように）
・座標は同じ丁目があればそれを使い、なければ国土地理院の住所検索で取る
・座標があってスーパーの情報がない部屋は、地図データ（OpenStreetMap）から一番近いスーパーを探す
"""

import json
import math
import os
import re
import sys
import time
from urllib import parse, request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, ".."))
sys.path.insert(0, HERE)
import common as C  # noqa: E402

DATA = os.path.join(ROOT, "data")
RAW = os.path.join(DATA, "raw")
PROPS = os.path.join(DATA, "properties.json")
PLACES = os.path.join(DATA, "places.json")
COND = os.path.join(DATA, "conditions.json")
STATUS = os.path.join(DATA, "status.json")
SUPER_CACHE = os.path.join(RAW, "osm_supermarkets.json")
EXTRA_STORES = os.path.join(DATA, "extra_stores.json")
MANUAL = os.path.join(DATA, "manual.json")
EXTRA_RANGE = 1000   # この距離（道のりの目安）までの例外の買い物先を足す

SOURCES = (("homes", "LIFULL HOME'S"), ("suumo", "SUUMO"))
UA = "house-hunting-build/1.0 (personal use; https://github.com/mamoru1126/house_hunting)"


def load(path, default=None):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def say(*a):
    print(*a)
    sys.stdout.flush()


# ---------------------------------------------------------------- ネット（使えないときは静かにあきらめる）

def get_json(url, timeout=25):
    req = request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    with request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def geocode(address):
    """国土地理院の住所検索で丁目の中心を取る"""
    q = C.our_address(address)
    try:
        res = get_json("https://msearch.gsi.go.jp/address-search/AddressSearch?q=" + parse.quote(q))
    except Exception as e:
        return None, "住所検索に失敗（%s）" % e
    for item in res or []:
        lng, lat = item["geometry"]["coordinates"]
        return {"lat": round(lat, 6), "lng": round(lng, 6), "area": q.replace("大阪市", "")}, None
    return None, "住所検索で見つからへん"


def dist_m(a, b):
    r = 6371000.0
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


OVERPASS = ("https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter")


def nearest_supermarket(lat, lng, cache, offline=False):
    key = "%.4f,%.4f" % (lat, lng)
    if key in cache:
        return cache[key]
    if offline:
        return None
    q = '[out:json][timeout:20];nwr(around:900,%f,%f)["shop"="supermarket"];out center tags;' % (lat, lng)
    for base in OVERPASS:
        try:
            res = get_json(base + "?data=" + parse.quote(q), timeout=30)
        except Exception:
            continue
        best = None
        for el in res.get("elements") or []:
            c = el.get("center") or el
            if "lat" not in c:
                continue
            d = dist_m((lat, lng), (c["lat"], c["lon"]))
            name = (el.get("tags") or {}).get("name")
            if best is None or d < best["m"]:
                best = {"name": name, "m": int(round(d / 10.0) * 10)}
        cache[key] = best or {"name": None, "m": None}
        time.sleep(1)
        return cache[key]
    return None


# ---------------------------------------------------------------- 本体

def main():
    dry = "--dry-run" in sys.argv
    offline = "--offline" in sys.argv
    today = C.today_jst()
    cond = load(COND)
    lim = C.search_limits(cond)
    prev = load(PROPS, {"properties": [], "excluded": []})
    places = load(PLACES, {"note": "", "properties": {}, "stations": {}})
    raws = dict((k, load(os.path.join(RAW, k + ".json"), {})) for k, _ in SOURCES)

    # 1) 全部の部屋をサイトの形にそろえる
    recs, dropped = [], {}

    def drop(p, why):
        dropped.setdefault(why, []).append("%s %s" % (p.get("name"), p.get("unit")))

    for src, label in SOURCES:
        raw = raws.get(src) or {}
        for p in raw.get("legacy") or []:
            q = dict(p)
            q["_source"] = label
            q["_legacy"] = True
            recs.append(q)
        for c in raw.get("rooms") or []:
            if not c.get("near"):
                continue
            recs.append(C.candidate_to_property(c, src, today))

    keep = []
    for p in recs:
        if p.get("area") and p["area"] < 25 and p.get("layout", "")[:1] in "234":
            drop(p, "広さが間取りに合わない掲載（掲載ミスらしい）")
            continue
        if not p.get("_legacy"):
            if lim["layouts"] and p["layout"] not in lim["layouts"] \
                    and re.sub(r"^(\d+)S", r"\1", p["layout"]) not in lim["layouts"]:
                drop(p, "間取り")
                continue
            if p["floor"] < lim["minFloor"]:
                drop(p, "階")
                continue
            if C.total(p, cond) > lim["maxTotal"]:
                drop(p, "家賃")
                continue
            if not any(n["station"] in lim["stations"] and n["walk"] <= lim["maxWalk"] for n in p["near"]):
                drop(p, "駅から遠い")
                continue
        keep.append(p)

    # 2) 同じ部屋をまとめる（HOME'S → 浴室乾燥機の情報あり → 安い順に優先）
    def rank(p):
        return (0 if p["_source"] == "LIFULL HOME'S" else 1,
                0 if p.get("bathDryer") else 1,
                C.total(p, cond))

    groups = []
    for p in sorted(keep, key=rank):
        sig = C.room_sig(p)
        for g in groups:
            if C.same_room(sig, g["sig"]):
                g["dups"].append(p)
                break
        else:
            groups.append({"sig": sig, "p": p, "dups": []})
    merged_dups = sum(len(g["dups"]) for g in groups)
    for g in groups:
        p = g["p"]
        for d in g["dups"]:
            for k in ("rooms", "supermarkets"):
                if not p.get(k) and d.get(k):
                    p[k] = d[k]
            if not p.get("bathDryer") and d.get("bathDryer"):
                p["bathDryer"] = d["bathDryer"]
            if (p.get("kitchen") or {}).get("burners") is None and (d.get("kitchen") or {}).get("burners") is not None:
                p["kitchen"] = d["kitchen"]

    # 3) 前と同じ部屋は前の id を使う
    prev_props = prev.get("properties") or []
    used = set(g["p"]["id"] for g in groups if g["p"].get("_legacy"))
    for g in groups:
        p = g["p"]
        if p.get("_legacy"):
            continue
        for q in prev_props:
            if q["id"] not in used and C.same_room(C.room_sig(p), C.room_sig(q)):
                p["id"] = q["id"]
                used.add(q["id"])
                break
    seen = set()
    for g in groups:
        base, n = g["p"]["id"], 2
        while g["p"]["id"] in seen:
            g["p"]["id"] = "%s-%d" % (base, n)
            n += 1
        seen.add(g["p"]["id"])

    # 4) 一覧・外した物件・保留に分ける（外した物件は HOME'S の分を先に入れて、同じ部屋は1件だけ）
    props, excl, pending, not_shown, excl_cands = [], [], [], [], []
    for g in groups:
        p = g["p"]
        b = p.get("bathDryer")
        if b in ("ok", "building"):
            props.append(p)
        elif b in ("none", "ng"):
            ev = C.evaluate(p, cond, skip=("bath", "super"))
            misses = sum(1 for v in ev.values() if v != "ok")
            if "ng" not in ev.values() and misses <= 1:
                excl_cands.append(C.excluded_entry(p))
            else:
                not_shown.append(p)
        else:
            pending.append(p)
    legacy_excl = []
    for src, _ in SOURCES:
        legacy_excl += (raws.get(src) or {}).get("legacyExcluded") or []
    for x in legacy_excl + excl_cands:
        sig = C.excluded_sig(x)
        if any(C.same_room(sig, C.room_sig(p)) for p in props):
            continue
        if any(x["url"] == e["url"] or C.same_room(sig, C.excluded_sig(e)) for e in excl):
            continue
        excl.append(x)

    order = dict((q["id"], i) for i, q in enumerate(prev_props))
    st_order = dict((s, i) for i, s in enumerate(lim["stations"]))
    props.sort(key=lambda p: (order.get(p["id"], 10 ** 6),
                              min([st_order.get(n["station"], 99) for n in p["near"]] or [99]),
                              C.min_walk(p, cond) or 99))

    # 5) 座標とスーパー
    old_places = places.get("properties") or {}
    by_area = {}
    for v in old_places.values():
        by_area.setdefault(C.addr_key(v.get("area", "")), v)
    new_places, no_coords = {}, []
    for p in props:
        if p["id"] in old_places:
            new_places[p["id"]] = old_places[p["id"]]
            continue
        hit = by_area.get(C.addr_key(p["address"]))
        if hit:
            new_places[p["id"]] = {"lat": hit["lat"], "lng": hit["lng"], "area": hit["area"]}
            continue
        if offline:
            no_coords.append(p)
            continue
        loc, err = geocode(p["address"])
        if loc:
            new_places[p["id"]] = loc
            by_area[C.addr_key(p["address"])] = loc
            time.sleep(0.5)
        else:
            no_coords.append(p)
    # 手入力の物件（data/manual.json の added）にも座標を付ける（一覧には core.js が重ねて出す）
    for p in (load(MANUAL, {}) or {}).get("added") or []:
        if not p.get("id") or not p.get("address"):
            continue
        if p["id"] in old_places:
            new_places[p["id"]] = old_places[p["id"]]
            continue
        hit = by_area.get(C.addr_key(p["address"]))
        if hit:
            new_places[p["id"]] = {"lat": hit["lat"], "lng": hit["lng"], "area": hit["area"]}
            continue
        if not offline:
            loc, err = geocode(p["address"])
            if loc:
                new_places[p["id"]] = loc
                by_area[C.addr_key(p["address"])] = loc
                continue
        no_coords.append(p)
    super_cache = load(SUPER_CACHE, {})
    supers_added = 0
    if True:
        for p in props:
            if p.get("supermarkets") or p["id"] not in new_places:
                continue
            loc = new_places[p["id"]]
            s = nearest_supermarket(loc["lat"], loc["lng"], super_cache, offline)
            if s and s.get("m") is not None:
                p["supermarkets"] = [{"name": s.get("name"), "m": s["m"]}]
                p["supermarketNote"] = "スーパーの距離は地図データ（OpenStreetMap）で丁目の中心から測った目安"
                supers_added += 1

    # 例外の買い物先（キューズモールなど）：丁目の中心からの直線距離×1.2を道のりの目安として足す
    extras = (load(EXTRA_STORES, {}) or {}).get("stores") or []
    extra_added = 0
    for p in props:
        loc = new_places.get(p["id"])
        if not loc or not extras:
            continue
        sm = [s for s in p.get("supermarkets") or [] if not s.get("extra")]
        for st in extras:
            m = int(round(dist_m((loc["lat"], loc["lng"]), (st["lat"], st["lng"])) * 1.2 / 10.0) * 10)
            if m <= EXTRA_RANGE:
                sm.append({"name": st["name"], "m": m, "extra": True})
                extra_added += 1
        sm.sort(key=lambda s: s["m"] if s.get("m") is not None else 99999)
        p["supermarkets"] = sm

    # 6) 書き出し
    out_props = []
    for p in props:
        out_props.append(dict((k, v) for k, v in p.items() if not k.startswith("_")))
    searched = "候補駅（%s）をそれぞれ駅徒歩%d分以内・%s・%d階以上・%s%d万円以下で検索" % (
        "・".join(lim["stations"]), lim["maxWalk"], "／".join(lim["layouts"]) or "間取り指定なし",
        lim["minFloor"], "管理費込み" if lim["withFee"] else "家賃", lim["maxTotal"] // 10000)
    fetched = [(raws.get(s) or {}).get("fetchedAt") for s, _ in SOURCES]
    checked = max([f[:10] for f in fetched if f] or [today.isoformat()])
    data = {"checkedAt": checked, "source": "LIFULL HOME'S・SUUMO", "searchedWith": searched,
            "properties": out_props, "excluded": excl}
    places_out = {"note": "物件の位置は掲載住所（丁目まで）の中心。座標は国土地理院の住所検索で取得",
                  "properties": new_places, "stations": places.get("stations") or {}}
    status = {
        "builtAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "sources": dict((s, {"fetchedAt": (raws.get(s) or {}).get("fetchedAt"),
                             "rooms": len((raws.get(s) or {}).get("rooms") or []),
                             "problems": (raws.get(s) or {}).get("problems") or []}) for s, _ in SOURCES),
        "properties": len(out_props), "excluded": len(excl), "pending": len(pending),
        "pendingRooms": ["%s %s %s" % (p["name"], p["unit"], p["url"]) for p in pending][:200],
    }

    say("物件：%d室（HOME'S %d・SUUMO %d）／外した物件：%d室／詳しいページ待ち：%d室／同じ部屋をまとめた：%d件"
        % (len(out_props), sum(1 for p in props if p["_source"] == "LIFULL HOME'S"),
           sum(1 for p in props if p["_source"] == "SUUMO"), len(excl), len(pending), merged_dups))
    for why, items in dropped.items():
        say("  外した（%s）：%d室" % (why, len(items)))
    if not_shown:
        say("  浴室乾燥機なしで、ほかの条件も足りない部屋：%d室（表示しない）" % len(not_shown))
    if extra_added:
        say("  例外の買い物先（data/extra_stores.json）を足した部屋：%d室" % extra_added)
    if supers_added:
        say("  地図データからスーパーを補った部屋：%d室" % supers_added)
    for p in no_coords:
        say("  ! 座標が取れなかった：%s %s（%s）" % (p["id"], p["address"], p["name"]))

    if dry:
        say("（--dry-run なので書き込みはしない）")
        return
    with open(PROPS, "w", encoding="utf-8") as f:
        f.write(C.dump_properties(data))
    with open(PLACES, "w", encoding="utf-8") as f:
        f.write(C.dump_places(places_out))
    with open(STATUS, "w", encoding="utf-8") as f:
        json.dump(status, f, ensure_ascii=False, indent=1)
        f.write("\n")
    if super_cache:
        os.makedirs(RAW, exist_ok=True)
        with open(SUPER_CACHE, "w", encoding="utf-8") as f:
            json.dump(super_cache, f, ensure_ascii=False, indent=0)


if __name__ == "__main__":
    main()
