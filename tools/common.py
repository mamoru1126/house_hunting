# -*- coding: utf-8 -*-
"""
部屋さがしサイトのデータづくりで共通に使う部品（build.py・homes.py から使う）

・文字の正規化、住所・建物名のそろえ方
・「同じ部屋か」の判定（住所の丁目か建物名・階・広さ。間取りの表記は不動産屋でばらつくので使わない）
・サイト（assets/core.js）と同じ条件の判定
・候補（collector の出力）→ サイトの物件データへの変換
・data/properties.json をいまと同じ書き方で書き出す
"""

import datetime
import json
import re
import unicodedata

# ---------------------------------------------------------------- 文字

KANJI_NUM = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10}
LAYOUT_RE = re.compile(r"(\d+S?(?:LDK|DK|LK|K|R))")
GENERIC_RE = re.compile(r"(駅.*(階建|徒歩|歩\d|分))|(^(賃貸)?(マンション|アパート)$)")


def nfkc(s):
    return unicodedata.normalize("NFKC", s or "")


def squash(s):
    return re.sub(r"\s+", " ", s or "").strip()


def _kanji_to_int(s):
    if s == "十":
        return 10
    if s.startswith("十"):
        return 10 + KANJI_NUM.get(s[1:], 0)
    if "十" in s:
        a, b = s.split("十", 1)
        return KANJI_NUM.get(a, 0) * 10 + KANJI_NUM.get(b, 0)
    return KANJI_NUM.get(s, 0)


def addr_key(address):
    """住所を「区＋町名＋丁目の数字」にそろえる（大阪府・大阪市・丁目の書き方の違いを吸収）"""
    s = nfkc(address).replace(" ", "")
    s = re.sub(r"^(大阪府|東京都|京都府|北海道|.{2,3}県)", "", s)
    s = re.sub(r"^[^\d区]*?市(?=[^\d]*?区)", "", s)
    s = re.sub(r"([一二三四五六七八九十]+)丁目", lambda m: "%d丁目" % _kanji_to_int(m.group(1)), s)
    m = re.match(r"^(.*?\D)(\d+)", s)
    if m:
        return m.group(1).replace("丁目", "") + m.group(2)
    return s.replace("丁目", "")


def is_generic(name):
    return bool(GENERIC_RE.search(nfkc(name)))


def name_key(name):
    s = nfkc(name)
    s = re.sub(r"^(賃貸)?(マンション|アパート|一戸建て|テラス・タウンハウス)\s*", "", s)
    s = re.sub(r"\s*\d+階.*$", "", s)
    s = re.sub(r"[\s・･\-ー－―‐]", "", s)
    return s.lower()


def parse_access(line):
    """'地下鉄中央線/堺筋本町駅 歩4分' や '中央線 堺筋本町駅 徒歩4分' → (路線, 駅, 分)"""
    t = nfkc(line)
    if re.search(r"(バス|車)\s*\d", t):
        return None
    m = re.search(r"^(.*?)[/ ]\s*([^/ ]+?)駅\s*(?:歩|徒歩)\s*(\d+)\s*分", t)
    if not m:
        return None
    return squash(m.group(1)), squash(m.group(2)), int(m.group(3))


def line_name(raw):
    s = nfkc(raw).strip()
    s = re.sub(r"^地下鉄", "", s)
    return s.replace("Osaka Metro", "").strip()


# ---------------------------------------------------------------- 同じ部屋か

def room_sig(p):
    """サイトの物件（properties の1件）から、同じ部屋を見分けるための情報"""
    return {"floor": p.get("floor"), "area": p.get("area"), "addr": addr_key(p.get("address", "")),
            "name": name_key(p.get("name", "")), "generic": is_generic(p.get("name", "")),
            "total": (p.get("rent") or 0) + (p.get("fee") or 0),
            "stations": [n["station"] for n in p.get("near") or []], "year": (p.get("built") or "")[:4]}


def excluded_sig(x):
    name = nfkc(x.get("name", ""))
    summ = nfkc(x.get("summary", ""))
    f = re.search(r"(\d+)階", name)
    a = re.search(r"([\d.]+)\s*(?:㎡|m)", summ)
    t = re.search(r"月\s*([\d.]+)\s*万", summ)
    st = re.match(r"^(\S+?)\s*徒歩", summ)
    y = re.search(r"(\d{4})年築", summ)
    return {"floor": int(f.group(1)) if f else None, "area": float(a.group(1)) if a else None, "addr": "",
            "name": name_key(name), "generic": is_generic(name), "tol": 1.0,
            "total": int(round(float(t.group(1)) * 10000)) if t else 0,
            "stations": [st.group(1)] if st else [], "year": y.group(1) if y else ""}


def same_room(a, b):
    """同じ部屋か。階が同じで広さがほぼ同じ（0.3㎡以内）うえで、
    ・建物名が両方あって一致（片方がもう片方を含む）→ 同じ
    ・丁目が同じ → 名前が片方でも無ければ同じ。名前が両方あって違うときは、
      同じ丁目の別の建物かもしれないので、広さ（0.05㎡以内）と家賃（5千円以内）までほぼ同じときだけ同じ"""
    if a.get("floor") is None or a["floor"] != b.get("floor"):
        return False
    if a.get("area") is None or b.get("area") is None:
        return False
    diff = abs(a["area"] - b["area"])
    if diff > max(a.get("tol", 0.3), b.get("tol", 0.3)):
        return False
    named = (not a.get("generic")) and (not b.get("generic")) and a.get("name") and b.get("name")
    if named and (a["name"] in b["name"] or b["name"] in a["name"]):
        return True
    if a.get("addr") and b.get("addr") and a["addr"] == b["addr"]:
        if not named:
            return True
        return diff <= 0.05 and bool(a.get("total")) and abs(a.get("total", 0) - b.get("total", 0)) <= 5000
    if (not a.get("addr") or not b.get("addr")) and not named:
        # 住所がない古い「外した物件」用：駅・築年・家賃がそろえば同じ
        if (set(a.get("stations") or []) & set(b.get("stations") or [])) and a.get("year") and a.get("year") == b.get("year"):
            return bool(a.get("total")) and abs(a.get("total", 0) - b.get("total", 0)) <= 5000
    return False


# ---------------------------------------------------------------- 条件の判定（assets/core.js と同じ）

PRIVATE_ROOMS = ("洋", "和", "S")
CHECK_ORDER = ["rooms", "bath", "walk", "super", "floor", "kitchen"]


def candidate_stations(cond):
    out = []
    for g in cond.get("stationGroups") or []:
        for s in g.get("stations") or []:
            if s and s not in out:
                out.append(s)
    return out


def active_checks(cond):
    keys = set()
    for m in cond.get("mustHaves") or []:
        for k in m.get("checks") or []:
            if k in CHECK_ORDER:
                keys.add(k)
    out = [k for k in CHECK_ORDER if k in keys]
    if (cond.get("budget") or {}).get("limit"):
        out.append("budget")
    return out


def total(p, cond):
    with_fee = (cond.get("budget") or {}).get("includesFee", True) is not False
    return p["rent"] + (p.get("fee") or 0 if with_fee else 0)


def min_walk(p, cond):
    st = candidate_stations(cond)
    w = [n["walk"] for n in p.get("near") or [] if not st or n["station"] in st]
    return min(w) if w else None


def _grade(v, t, better):
    if better == "high":
        if v >= t["ok"]:
            return "ok"
        return "near" if t.get("near") is not None and v >= t["near"] else "ng"
    if v <= t["ok"]:
        return "ok"
    return "near" if t.get("near") is not None and v <= t["near"] else "ng"


def judge(key, p, cond):
    t = (cond.get("thresholds") or {}).get(key) or {}
    if key == "rooms":
        if not p.get("rooms"):
            return "unknown"
        priv = sorted([r["jo"] for r in p["rooms"] if r["name"] in PRIVATE_ROOMS], reverse=True)
        return "ng" if len(priv) < 2 else _grade(priv[1], t, "high")
    if key == "bath":
        if p.get("bathDryer") in ("ok", "building"):
            return "ok"
        return "ng" if p.get("bathDryer") == "ng" else "unknown"
    if key == "walk":
        w = min_walk(p, cond)
        return "unknown" if w is None else _grade(w, t, "low")
    if key == "super":
        ms = [s.get("m") for s in p.get("supermarkets") or [] if s.get("m") is not None]
        return "unknown" if not ms else _grade(min(ms), t, "low")
    if key == "floor":
        return _grade(p["floor"], t, "high")
    if key == "kitchen":
        b = (p.get("kitchen") or {}).get("burners")
        return "unknown" if b is None else ("ok" if b >= t.get("ok", 2) else "ng")
    if key == "budget":
        bt = cond.get("budget") or {}
        near = bt["near"] if bt.get("near") and bt["near"] > bt["limit"] else None
        return _grade(total(p, cond), {"ok": bt["limit"], "near": near}, "low")
    return "unknown"


def evaluate(p, cond, skip=()):
    res = {}
    for k in active_checks(cond):
        if k not in skip:
            res[k] = judge(k, p, cond)
    return res


def search_limits(cond):
    """探す範囲（「あと少し」まで含める）"""
    th = cond.get("thresholds") or {}

    def loose(key, default):
        t = th.get(key) or {}
        v = t.get("near")
        return v if v is not None else t.get("ok", default)

    b = cond.get("budget") or {}
    max_total = b.get("limit") or 170000
    if b.get("near") and b["near"] > max_total:
        max_total = b["near"]
    return {"stations": candidate_stations(cond),
            "layouts": [nfkc(x).upper() for x in cond.get("layouts") or []],
            "maxWalk": int(loose("walk", 10)), "minFloor": int(loose("floor", 3)),
            "maxTotal": int(max_total), "withFee": b.get("includesFee", True) is not False}


# ---------------------------------------------------------------- 候補 → サイトの物件データ

FEATURES = [("オートロック", "オートロック"), ("宅配ボックス", "宅配ボックス"), ("追焚", "追い焚き"), ("追い焚き", "追い焚き"),
            ("独立洗面", "独立洗面台"), ("洗面所独立", "独立洗面台"), ("浴室TV", "浴室TV"), ("24時間ゴミ", "24時間ゴミ出し"),
            ("ウォークインクローゼット", "ウォークインクローゼット"), ("食器洗", "食洗機"), ("床暖房", "床暖房"),
            ("ディスポーザー", "ディスポーザー")]


def our_address(addr):
    s = nfkc(addr).replace(" ", "")
    s = re.sub(r"^大阪府", "", s)
    m = re.match(r"^(.*?\D)(\d+)$", s)
    if m and "丁目" not in s:
        return "%s%s丁目" % (m.group(1), m.group(2))
    return s


def money_text(v):
    t = squash(nfkc(v or ""))
    if t in ("", "-", "−", "―", "0円", "無", "なし"):
        return "なし"
    return t


def iso_date(text, fallback):
    m = re.search(r"(\d{4})\s*[/年-]\s*(\d{1,2})\s*[/月-]\s*(\d{1,2})", nfkc(text or ""))
    if m:
        return "%s-%02d-%02d" % (m.group(1), int(m.group(2)), int(m.group(3)))
    return fallback


def kitchen_text(equipment):
    parts = [p.strip() for p in re.split(r"[、,/]", nfkc(equipment or "")) if p.strip()]
    keep = [p for p in parts if re.search(r"コンロ|キッチン|クッキング|IH", p)]
    return "・".join(keep[:4])


def features_of(equipment):
    eq = nfkc(equipment or "")
    out = []
    for key, label in FEATURES:
        if key in eq and label not in out:
            out.append(label)
    return out


def age_of(text):
    t = nfkc(text or "")
    if "新築" in t:
        return 0
    m = re.search(r"築\s*(\d+)\s*年", t)
    return int(m.group(1)) if m else None


def access_text(lines):
    out = []
    for line in lines or []:
        a = parse_access(line)
        if a:
            out.append("%s %s駅 徒歩%d分" % (line_name(a[0]), a[1], a[2]))
    return out


def display_name(c):
    near0 = c["near"][0]
    if c.get("nameGeneric") or is_generic(c["name"]):
        return "%s駅 徒歩%d分のマンション" % (near0["station"], near0["walk"]), True
    return c["name"], False


def candidate_to_property(c, source, today):
    """collector（suumo.py / homes.py）の1室 → data/properties.json の1件"""
    d = c.get("detail") or {}
    name, generic = display_name(c)
    built = d.get("built") or ""
    approx = False
    if not built:
        age = age_of(c.get("age"))
        built = "%d-01" % (today.year - (age or 0))
        approx = True
    eq = d.get("equipment") or ""
    label = {"suumo": "SUUMO", "homes": "LIFULL HOME'S"}.get(source, source)
    notes = []
    contract = d.get("contract") or ""
    if "定期借家" in contract:
        term = re.sub(r"定期借家\s*", "", contract).strip()
        notes.append("定期借家（%s）" % term if term else "定期借家")
    if approx:
        notes.append("築年月は掲載の築年数からの目安")
    if not d.get("rooms"):
        notes.append("各部屋の広さは掲載に記載なし（間取り図で確認）")
    for n in c.get("notes") or []:
        if n not in notes:
            notes.append(n)
    bath = d.get("bathDryer")
    p = {"id": c.get("propertyId") or ("%s-%s" % (source, re.sub(r"^(jnc|bc)_", "", c["id"])))}
    p["name"] = name
    if generic:
        p["nameNote"] = "建物名は掲載なし"
    p.update({
        "unit": "%s階" % c["floor"],
        "address": our_address(d.get("address") or c["address"]),
        "near": [{"station": n["station"], "walk": n["walk"], "line": line_name(n["line"])} for n in c["near"]],
        "access": access_text(d.get("access") or c.get("access")),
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
        "bathDryer": {"ok": "ok", "none": "none"}.get(bath),
        "kitchen": {"burners": d.get("burners"), "text": kitchen_text(eq) or "掲載に記載なし"},
        "supermarkets": [{"name": (re.sub(r"^スーパー\s*[:：]?\s*", "", s.get("text") or s.get("name") or "").strip() or None),
                          "m": s.get("m")} for s in d.get("supermarkets") or []],
        "features": features_of(eq),
        "available": "即入居可" if (d.get("available") or "").startswith("即") else (d.get("available") or "掲載に記載なし"),
        "listingUpdated": iso_date(d.get("updated"), today.isoformat()),
        "url": c["url"],
        "notes": notes,
        "_source": label,
    })
    if p["bathDryer"] is None:
        del p["bathDryer"]
    return p


def excluded_entry(p):
    near0 = p["near"][0]
    rooms = "・".join("%s%s%s" % (r["name"], jo_text(r["jo"]), "" if r["name"] in PRIVATE_ROOMS else "帖")
                     for r in p.get("rooms") or [])
    total_man = ("%.1f" % ((p["rent"] + (p.get("fee") or 0)) / 10000.0)).rstrip("0").rstrip(".")
    summary = "%s 徒歩%d分／月%s万円／%s %s㎡%s／%s年築／%s" % (
        near0["station"], near0["walk"], total_man, p["layout"], p["area"],
        "（%s）" % rooms if rooms else "", p["built"][:4], p.get("_source", ""))
    return {"name": "%s %s" % (p["name"], p["unit"]), "summary": summary, "url": p["url"]}


def jo_text(v):
    return ("%s" % v).rstrip("0").rstrip(".") if isinstance(v, float) else str(v)


# ---------------------------------------------------------------- 書き出し（いまのファイルと同じ書き方）

def inline(v):
    if isinstance(v, dict):
        return "{ " + ", ".join("%s: %s" % (json.dumps(k, ensure_ascii=False), inline(x)) for k, x in v.items()) + " }"
    if isinstance(v, list):
        return "[" + ", ".join(inline(x) for x in v) + "]"
    return json.dumps(v, ensure_ascii=False)


def block(obj, indent):
    pad = " " * indent
    rows = ["%s%s: %s" % (pad + "  ", json.dumps(k, ensure_ascii=False), inline(v)) for k, v in obj.items()]
    return pad + "{\n" + ",\n".join(rows) + "\n" + pad + "}"


def dump_properties(data):
    head = []
    for k, v in data.items():
        if k in ("properties", "excluded"):
            continue
        head.append("  %s: %s" % (json.dumps(k, ensure_ascii=False), inline(v)))
    props = ",\n".join(block(p, 4) for p in data.get("properties") or [])
    excl = ",\n".join("    " + inline(x) for x in data.get("excluded") or [])
    text = "{\n" + ",\n".join(head) + ",\n"
    text += '  "properties": [\n' + props + ("\n" if props else "") + "  ],\n"
    text += '  "excluded": [\n' + excl + ("\n" if excl else "") + "  ]\n}\n"
    json.loads(text)
    return text


def dump_places(places):
    out = ["{"]
    out.append("  %s: %s," % (json.dumps("note", ensure_ascii=False), json.dumps(places.get("note", ""), ensure_ascii=False)))
    rows = ["    %s: %s" % (json.dumps(k, ensure_ascii=False), inline(v)) for k, v in (places.get("properties") or {}).items()]
    out.append('  "properties": {\n' + ",\n".join(rows) + "\n  },")
    rows = ["    %s: %s" % (json.dumps(k, ensure_ascii=False), inline(v)) for k, v in (places.get("stations") or {}).items()]
    out.append('  "stations": {\n' + ",\n".join(rows) + "\n  }")
    out.append("}")
    text = "\n".join(out) + "\n"
    json.loads(text)
    return text


def today_jst():
    return (datetime.datetime.utcnow() + datetime.timedelta(hours=9)).date()


# ---------------------------------------------------------------- スーパーのチェーン（assets/map.js の CHAINS と同じにする）

SUPER_CHAINS = [
    "ライフ", "万代", "コノミヤ", "イオン", "マックスバリュ", "ダイエー", "グルメシティ", "フーディアム",
    "フレスコ", "業務スーパー", "成城石井", "KOHYO", "コーヨー", "光洋", "阪急オアシス", "関西スーパー",
    "スーパー玉出", "イズミヤ", "デイリーカナート", "ピーコック", "平和堂", "サンディ", "ラ・ムー",
    "西友", "オーケー", "ロピア", "トップワールド", "生鮮館なかやま", "サボイ", "食品館アプロ", "スーパーサンコー",
    "まいばすけっと", "デイリーマート", "MaxValu", "AEON", "LIFE",
]


def is_chain(name):
    n = nfkc(name or "")
    return any(nfkc(c) in n for c in SUPER_CHAINS)

