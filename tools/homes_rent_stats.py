#!/usr/bin/env python3
"""HOME'S の一覧から書き出した部屋（data/raw/homes_rent_rows.csv）で、家賃の中央値・平均・最大値を出す。

一覧の書き出しは Claude が HOME'S の駅ごとの一覧（徒歩10分以内・2LDK／2DK・家賃の幅で区切る）を
読んで作る。このスクリプトは、その表から同じ部屋の重複をまとめて data/raw/homes_rent_stats.json を作る。
中身の形は SUUMO の集計（data/raw/suumo_rent_stats.json）とそろえてある。

    python3 tools/homes_rent_stats.py            # 集計して保存
    python3 tools/homes_rent_stats.py --dry-run  # 保存せずに結果だけ表示
"""
import csv
import json
import os
import re
import statistics as stt
import sys
import unicodedata
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ROWS = os.path.join(ROOT, "data", "raw", "homes_rent_rows.csv")
OUT = os.path.join(ROOT, "data", "raw", "homes_rent_stats.json")
CONDITIONS = os.path.join(ROOT, "data", "conditions.json")
LAYOUTS = ["2DK", "2LDK"]
MIN_AREA = 25  # SUUMO の集計と同じ（これより狭い2DK・2LDKは表記の誤りとみなす）
JST = timezone(timedelta(hours=9))


def town_key(address):
    """住所を「町名＋丁目」までにそろえる（区は書き方がぶれるので使わない）。"""
    s = unicodedata.normalize("NFKC", address or "").replace(" ", "")
    s = re.sub(r"^大阪府", "", s)
    s = re.sub(r"^大阪市", "", s)
    s = re.sub(r"^[^\d]{1,3}?区", "", s)
    m = re.match(r"([^\dA-Za-z\-(（、,]+?)(\d+丁目)?(?=[\dA-Za-z\-(（、,]|$)", s)
    if not m:
        return s
    return m.group(1) + (m.group(2) or "")


def to_int(v):
    try:
        return int(float(v))
    except (TypeError, ValueError):
        return None


def summary(values):
    v = sorted(values)
    if not v:
        return {"n": 0}
    out = {"n": len(v), "mean": int(round(stt.mean(v))), "median": int(round(stt.median(v))),
           "min": v[0], "max": v[-1]}
    if len(v) >= 4:
        q = stt.quantiles(v, n=4)
        out["p25"], out["p75"] = int(round(q[0])), int(round(q[2]))
    return out


def man(v):
    return "-" if v is None else "%.1f万" % (v / 10000.0)


def main():
    dry = "--dry-run" in sys.argv
    cond = json.load(open(CONDITIONS, encoding="utf-8"))
    stations = [s for g in cond.get("stationGroups", []) for s in g.get("stations", [])]
    order = {s: i for i, s in enumerate(stations)}
    cap = (cond.get("budget") or {}).get("near") or 170000
    min_floor = 3

    rooms = {}
    raw = 0
    skipped = 0
    with open(ROWS, encoding="utf-8") as f:
        for r in csv.DictReader(f):
            raw += 1
            lay = r["layout"]
            rent = r["rent_man"]
            try:
                rent = int(round(float(rent) * 10000))
                area = float(r["area"])
            except ValueError:
                skipped += 1
                continue
            if lay not in LAYOUTS or area < MIN_AREA or rent <= 0:
                skipped += 1
                continue
            fee = to_int(r["fee"]) or 0
            floor = to_int(r["floor"])
            walk = to_int(r["walk"])
            # 同じ部屋の重複掲載：同じ町・階・広さ・家賃。
            # 1つの階に同じ広さの部屋が2つ以上あることが多いので、家賃も鍵に入れる
            key = (lay, town_key(r["address"]), floor, round(area, 1), rent)
            rec = rooms.get(key)
            if rec is None:
                rec = rooms[key] = {"layout": lay, "address": r["address"], "floor": floor, "area": area,
                                    "rent": rent, "fee": fee, "walks": {}}
            elif fee < rec["fee"]:
                rec["fee"] = fee
            st = r["station"]
            w = walk if walk is not None else 99
            rec["walks"][st] = min(w, rec["walks"].get(st, 99))

    recs = []
    for rec in rooms.values():
        st = min(rec["walks"].items(), key=lambda kv: (kv[1], order.get(kv[0], 99)))[0]
        rec["station"] = st
        rec["total"] = rec["rent"] + rec["fee"]
        recs.append(rec)

    def block(xs):
        tot = [x["total"] for x in xs]
        return {
            "rent": summary([x["rent"] for x in xs]),
            "total": summary(tot),
            "areaMedian": summary([x["area"] for x in xs]).get("median"),
            "underCap": round(100.0 * sum(1 for t in tot if t <= cap) / len(tot), 1) if tot else None,
        }

    result = {"layouts": {}, "floor3plus": {}, "stations": {}}
    for lay in LAYOUTS:
        xs = [x for x in recs if x["layout"] == lay]
        result["layouts"][lay] = block(xs)
        result["floor3plus"][lay] = block([x for x in xs if (x["floor"] or 0) >= min_floor])
        for st in stations:
            ys = [x for x in xs if x["station"] == st]
            if ys:
                tot = summary([y["total"] for y in ys])
                result["stations"].setdefault(st, {})[lay] = {
                    "n": len(ys), "totalMedian": tot["median"], "totalMean": tot["mean"],
                    "total": tot, "rent": summary([y["rent"] for y in ys])}

    mtime = datetime.fromtimestamp(os.path.getmtime(ROWS), JST)
    out = {
        "source": "LIFULL HOME'S",
        "fetchedAt": mtime.replace(microsecond=0).isoformat(),
        "note": "候補駅から徒歩10分以内の2DK・2LDK（家賃の上限・階の条件なし）を HOME'S の一覧から書き出して集計。"
                "同じ部屋の重複掲載（同じ町・階・広さ・家賃）はまとめた。駅は物件からいちばん近い候補駅。金額は円",
        "stations": stations,
        "cap": cap,
        "rowsRead": raw,
        "rooms": len(recs),
        "result": result,
        "problems": [],
    }

    print("書き出した行 %d（対象外 %d）→ 部屋 %d" % (raw, skipped, len(recs)))
    for lay in LAYOUTS:
        b = result["layouts"][lay]
        t, r = b["total"], b["rent"]
        print("%s  %d室  管理費込み 中央値%s 平均%s 最大%s  家賃のみ 中央値%s 平均%s  %s以下 %s%%"
              % (lay, t["n"], man(t.get("median")), man(t.get("mean")), man(t.get("max")),
                 man(r.get("median")), man(r.get("mean")), man(cap), b["underCap"]))
        for st in stations:
            c = result["stations"].get(st, {}).get(lay)
            if c:
                print("   %-6s %3d室  中央値%s 平均%s 最大%s" % (st, c["n"], man(c["total"]["median"]),
                                                        man(c["total"]["mean"]), man(c["total"]["max"])))
    if dry:
        return
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
        f.write("\n")
    print("保存：%s" % os.path.relpath(OUT, ROOT))


if __name__ == "__main__":
    main()
