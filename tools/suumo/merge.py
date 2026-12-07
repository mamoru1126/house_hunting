#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SUUMOの候補（iPhoneの suumo.py の結果）をサイトのデータに取り込む。

  python3 tools/suumo/merge.py                      … data/suumo_candidates.json を取り込む
  python3 tools/suumo/merge.py 貼り付けたファイル      … チャットに貼られた結果（先頭が【SUUMOの候補】の文字列）を取り込む
  python3 tools/suumo/merge.py --dry-run            … 書き込まずに結果だけ表示
  python3 tools/suumo/merge.py --skip jnc_0001,jnc_0002  … 指定の部屋は取り込まない（HOME'Sに同じ部屋があったときなど）

・サイトに同じ部屋がある（HOME'S・SUUMO・外した物件のどれか）ときは取り込まない（重複させない）
・浴室乾燥機が「あり」→ properties、「記載なし」→ excluded、詳しいページを見られていない部屋は保留（候補に残す）
・座標は同じ丁目の物件があればそれを使う。なければ「座標が必要」と表示するので、国土地理院で調べて places.json に入れる
"""

import datetime
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
sys.path.insert(0, HERE)
import suumo as S  # noqa: E402

PROPS = os.path.join(ROOT, "data", "properties.json")
PLACES = os.path.join(ROOT, "data", "places.json")
CANDS = os.path.join(ROOT, "data", "suumo_candidates.json")

FEATURES = [("オートロック", "オートロック"), ("宅配ボックス", "宅配ボックス"), ("追焚", "追い焚き"), ("追い焚き", "追い焚き"),
            ("独立洗面", "独立洗面台"), ("洗面所独立", "独立洗面台"), ("浴室TV", "浴室TV"), ("24時間ゴミ", "24時間ゴミ出し"),
            ("ウォークインクローゼット", "ウォークインクローゼット"), ("食器洗", "食洗機"), ("床暖房", "床暖房"),
            ("ディスポーザー", "ディスポーザー"), ("タワー", "タワーマンション")]


def load_candidates(path):
    with open(path, encoding="utf-8") as f:
        text = f.read()
    i = text.find("{")
    if i < 0:
        raise SystemExit("候補のJSONが見つからへん: %s" % path)
    return json.loads(text[i:])


def line_name(raw):
    s = S.nfkc(raw).strip()
    s = re.sub(r"^地下鉄", "", s)
    s = s.replace("Osaka Metro", "").strip()
    return s


def access_text(lines):
    out = []
    for line in lines:
        a = S.parse_access(line)
        if a:
            out.append("%s %s駅 徒歩%d分" % (line_name(a[0]), a[1], a[2]))
    return out


def our_address(addr):
    s = S.nfkc(addr).replace(" ", "")
    s = re.sub(r"^大阪府", "", s)
    m = re.match(r"^(.*?\D)(\d+)$", s)
    if m and "丁目" not in s:
        return "%s%s丁目" % (m.group(1), m.group(2))
    return s


def money_text(v):
    t = S.squash(S.nfkc(v or ""))
    if t in ("", "-", "−", "―", "0円", "無"):
        return "なし"
    return t


def iso_date(text, fallback):
    m = re.search(r"(\d{4})\s*[/年-]\s*(\d{1,2})\s*[/月-]\s*(\d{1,2})", S.nfkc(text or ""))
    if m:
        return "%s-%02d-%02d" % (m.group(1), int(m.group(2)), int(m.group(3)))
    return fallback


def kitchen_text(equipment):
    parts = [p.strip() for p in re.split(r"[、,/]", S.nfkc(equipment or "")) if p.strip()]
    keep = [p for p in parts if re.search(r"コンロ|キッチン|クッキング|IH", p)]
    return "・".join(keep[:4])


def supermarkets_of(d):
    out = []
    for x in d.get("supermarkets") or []:
        name = re.sub(r"^(スーパー)\s*[:：]?\s*", "", x.get("text", "")).strip() or None
        out.append({"name": name, "m": x.get("m")})
    return out


def features_of(equipment):
    eq = S.nfkc(equipment or "")
    out = []
    for key, label in FEATURES:
        if key in eq and label not in out:
            out.append(label)
    return out


def built_of(c, d, today):
    if d.get("built"):
        return d["built"], False
    age = S.age_of(c.get("age") or "")
    if age is None:
        return "%d-01" % today.year, True
    return "%d-01" % (today.year - age), True


def to_property(c, today):
    d = c.get("detail") or {}
    near0 = c["near"][0]
    generic = c.get("nameGeneric") or S.is_generic(c["name"])
    name = "%s駅 徒歩%d分のマンション" % (near0["station"], near0["walk"]) if generic else c["name"]
    built, approx = built_of(c, d, today)
    eq = d.get("equipment") or ""
    notes = ["SUUMOの掲載から追加（%d月%d日）" % (today.month, today.day)]
    contract = d.get("contract") or ""
    if "定期借家" in contract:
        term = re.sub(r"定期借家\s*", "", contract).strip()
        notes.append("定期借家（%s）" % term if term else "定期借家")
    if approx:
        notes.append("築年月は掲載の築年数からの目安")
    if not d.get("rooms"):
        notes.append("各部屋の広さは掲載に記載なし（間取り図で確認）")
    p = {
        "id": "suumo-" + re.sub(r"^(jnc|bc)_", "", c["id"]),
        "name": name,
    }
    if generic:
        p["nameNote"] = "建物名は掲載なし"
    p.update({
        "unit": "%s階" % c["floor"],
        "address": our_address(d.get("address") or c["address"]),
        "near": [{"station": n["station"], "walk": n["walk"], "line": line_name(n["line"])} for n in c["near"]],
        "access": access_text(d.get("access") or c.get("access") or []),
        "rent": c["rent"],
        "fee": c["fee"],
        "deposit": money_text(d.get("deposit") or c.get("deposit")),
        "keyMoney": money_text(d.get("keyMoney") or c.get("keyMoney")),
        "layout": c["layout"],
        "area": c["area"],
        "rooms": d.get("rooms") or [],
        "floor": c["floor"],
        "floors": d.get("floors") or c.get("floors"),
        "built": built,
        "facing": d.get("facing") or None,
        "bathDryer": "ok",
        "kitchen": {"burners": d.get("burners"), "text": kitchen_text(eq) or "掲載に記載なし"},
        "supermarkets": supermarkets_of(d),
        "features": features_of(eq),
        "available": ("即入居可" if (d.get("available") or "").startswith("即") else (d.get("available") or "掲載に記載なし")),
        "listingUpdated": iso_date(d.get("updated"), today.isoformat()),
        "url": c["url"],
        "notes": notes,
    })
    return p


def to_excluded(c):
    d = c.get("detail") or {}
    near0 = c["near"][0]
    generic = c.get("nameGeneric") or S.is_generic(c["name"])
    name = ("%s駅 徒歩%d分のマンション" % (near0["station"], near0["walk"]) if generic else c["name"]) + " %s階" % c["floor"]
    rooms = "・".join("%s%s%s" % (r["name"], r["jo"], "" if r["name"] in ("洋", "和", "S") else "帖")
                     for r in d.get("rooms") or [])
    built = (d.get("built") or "")[:4]
    total = (c["rent"] + c["fee"]) / 10000.0
    summary = "%s 徒歩%d分／月%s万円／%s %s㎡%s%s／SUUMO" % (
        near0["station"], near0["walk"], ("%.1f" % total).rstrip("0").rstrip("."), c["layout"], c["area"],
        "（%s）" % rooms if rooms else "", "／%s年築" % built if built else "")
    return {"name": name, "summary": summary, "url": c["url"]}


# ---------------- JSONを今のファイルと同じ書き方で出す

def inline(v):
    if isinstance(v, dict):
        return "{ " + ", ".join("%s: %s" % (json.dumps(k, ensure_ascii=False), inline(x)) for k, x in v.items()) + " }"
    if isinstance(v, list):
        return "[" + ", ".join(inline(x) for x in v) + "]"
    return json.dumps(v, ensure_ascii=False)


def block(obj, indent):
    pad = " " * indent
    lines = ["%s%s: %s" % (pad + "  ", json.dumps(k, ensure_ascii=False), inline(v)) for k, v in obj.items()]
    return pad + "{\n" + ",\n".join(lines) + "\n" + pad + "}"


def insert_items(text, key, items, indent):
    """"key": [ ... ] の配列の最後に items を足す（書式を崩さない）"""
    if not items:
        return text
    m = re.search(r'"%s"\s*:\s*\[' % re.escape(key), text)
    if not m:
        raise SystemExit("%s が見つからへん" % key)
    depth = 0
    i = m.end() - 1
    in_str = False
    esc = False
    while i < len(text):
        ch = text[i]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
        else:
            if ch == '"':
                in_str = True
            elif ch == "[":
                depth += 1
            elif ch == "]":
                depth -= 1
                if depth == 0:
                    break
        i += 1
    body = text[m.end():i]
    rendered = ",\n".join(block(it, indent) if key == "properties" else (" " * indent + inline(it)) for it in items)
    if body.strip():
        new_body = body.rstrip() + ",\n" + rendered + "\n" + " " * (indent - 2)
    else:
        new_body = "\n" + rendered + "\n" + " " * (indent - 2)
    return text[:m.end()] + new_body + text[i:]


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    dry = "--dry-run" in sys.argv
    skip = set()
    for i, a in enumerate(sys.argv):
        if a == "--skip" and i + 1 < len(sys.argv):
            skip |= set(x.strip() for x in sys.argv[i + 1].split(",") if x.strip())
            if sys.argv[i + 1] in args:
                args.remove(sys.argv[i + 1])
    src = args[0] if args else CANDS
    if not os.path.exists(src):
        print("候補ファイルがない（%s）。取り込むものはなし。" % src)
        return
    payload = load_candidates(src)
    cands = payload.get("candidates") or []
    today = datetime.date.today()

    with open(PROPS, encoding="utf-8") as f:
        props_text = f.read()
    data = json.loads(props_text)
    entries = S.site_entries(data)

    added, excluded, pending, dup, skipped = [], [], [], [], []
    seen_ids = set(p["id"] for p in data.get("properties") or [])
    for c in cands:
        if c["id"] in skip:
            skipped.append(c)
            continue
        if not c.get("near"):
            dup.append((c, "候補駅から遠い"))
            continue
        room = {"floor": c["floor"], "area": c["area"], "layout": c["layout"]}
        b = {"name": c["name"], "address": c["address"], "near": c["near"]}
        same = S.find_same(room, b, entries)
        if same:
            dup.append((c, "%s（%s）" % (same["label"], same["src"])))
            continue
        d = c.get("detail") or {}
        if d.get("bathDryer") == "ok":
            p = to_property(c, today)
            if p["id"] in seen_ids:
                dup.append((c, "同じIDがある"))
                continue
            seen_ids.add(p["id"])
            added.append(p)
        elif d.get("bathDryer") == "none":
            excluded.append(to_excluded(c))
        else:
            pending.append(c)
            continue
        # 取り込んだ部屋も、以降の候補の重複チェックに入れる
        entries = S.site_entries({"properties": (data.get("properties") or []) + added,
                                  "excluded": (data.get("excluded") or []) + excluded})

    print("取り込み：%d室（浴乾あり）／外した物件へ：%d室／保留：%d室／重複などで除外：%d室／指定で除外：%d室"
          % (len(added), len(excluded), len(pending), len(dup), len(skipped)))
    for p in added:
        print("  + %s %s %s %s㎡ 月%.1f万 %s" % (p["name"], p["unit"], p["layout"], p["area"], (p["rent"] + p["fee"]) / 1e4, p["id"]))
    for x in excluded:
        print("  - 外した物件：%s" % x["name"])
    for c in pending:
        print("  ? 保留（詳しいページ未確認）：%s %s階 %s" % (c["name"], c["floor"], c["url"]))
    for c, why in dup:
        print("  = 重複：%s %s階 → %s" % (c["name"], c["floor"], why))

    with open(PLACES, encoding="utf-8") as f:
        places_text = f.read()
    places = json.loads(places_text)
    need = []
    new_places = {}
    by_area = {}
    for pid, v in (places.get("properties") or {}).items():
        by_area.setdefault(S.addr_key(v.get("area", "")), v)
    for p in added:
        hit = by_area.get(S.addr_key(p["address"]))
        if hit:
            new_places[p["id"]] = {"lat": hit["lat"], "lng": hit["lng"], "area": hit["area"]}
        else:
            need.append(p)
    for p in need:
        print("  ! 座標が必要：%s %s（%s）" % (p["id"], p["address"], p["name"]))

    if dry:
        print("（--dry-run なので書き込みはしない）")
        return

    if added or excluded:
        t = insert_items(props_text, "properties", added, 4)
        t = insert_items(t, "excluded", excluded, 4)
        json.loads(t)
        with open(PROPS, "w", encoding="utf-8") as f:
            f.write(t)
    if new_places:
        t = places_text
        m = re.search(r'"properties"\s*:\s*\{', t)
        lines = ",\n".join('    %s: %s' % (json.dumps(k, ensure_ascii=False), inline(v)) for k, v in new_places.items())
        t = t[:m.end()] + "\n" + lines + "," + t[m.end():]
        json.loads(t)
        with open(PLACES, "w", encoding="utf-8") as f:
            f.write(t)
    if os.path.abspath(src) == os.path.abspath(CANDS):
        payload["candidates"] = pending
        payload["mergedAt"] = today.isoformat()
        with open(CANDS, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=1)
            f.write("\n")
    if need:
        print("座標が必要な物件がある。国土地理院の住所検索で丁目の座標を取り、data/places.json の properties に足すこと。")


if __name__ == "__main__":
    main()
