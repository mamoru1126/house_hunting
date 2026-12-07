#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
LIFULL HOME'S から条件に合う部屋を集めて data/raw/homes.json に書く（サーバーの毎日の更新で使う）

  python3 tools/homes.py           … 集める（2回目からは部屋ページを覚えているので速い）
  python3 tools/homes.py --check   … 各駅の1ページ目と部屋ページ1件だけ読んで、読み取れたかを表示する

・条件は data/conditions.json、駅のページは tools/homes_stations.json
・一覧で「家賃・徒歩・間取り」を絞り、手元で「階」なども確かめてから部屋ページを読む
・止められたり、どの駅も読めなかったりしたときは data/raw/homes.json を書き換えない（前回のデータのまま）
・Playwright（ブラウザを動かす部品）が入っていれば、本物のブラウザ（Chromium）でページを開く。
  HOME'S の「ロボットでないかの確認ページ」はブラウザ自身がこなす。正体は隠さない（偽装・CAPTCHAを解くことはしない）。
  CAPTCHA（人の確認）が出たり、確認ページから進めなかったりしたら、そこで止める
  HH_HOMES_FETCH=http でブラウザを使わない、HH_HOMES_FETCH=browser でブラウザ必須
"""

import datetime
import json
import os
import random
import re
import sys
import time
from urllib import parse

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, ".."))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "suumo"))
import common as C  # noqa: E402
import suumo as S  # noqa: E402  （HTMLの読み取りと通信の部品を使い回す）

ORIGIN = os.environ.get("HH_HOMES_ORIGIN", "https://www.homes.co.jp")
COND = os.path.join(ROOT, "data", "conditions.json")
STATIONS = os.path.join(HERE, "homes_stations.json")
OUT = os.path.join(ROOT, "data", "raw", "homes.json")
CACHE = os.path.join(HERE, "homes_cache.json")
MAX_PAGES = 20      # 1駅あたりの最大ページ数
MAX_DETAILS = 400   # 1回で読む部屋ページの最大数（残りは次回）
CACHE_DAYS = 30     # 部屋ページを覚えておく日数

say = S.say
ROOM_HREF = re.compile(r"/chintai/room/([0-9a-f]{16,})/?")
BUILDING_PREFIX = re.compile(r"^(PR)?\s*賃貸(マンション|アパート|一戸建て?|テラスハウス|タウンハウス|その他)\s*")
LABELS = ("所在地", "交通", "築年数", "階数", "賃料", "専有面積", "間取り", "建物種別", "掲載物件", "構造")
BLOCK_MARKS = ("Access Denied", "Incapsula incident", "cf-chl-", "Just a moment...", "Pardon Our Interruption")
JST = datetime.timezone(datetime.timedelta(hours=9))
FLOOR_RE = re.compile(r"(?:^|\s)(B?\d+)(?:\s*-\s*\d+)?\s*階(?!建)")


# ---------------------------------------------------------------- 通信

_last = [0.0]


DEBUG_PAGE = os.path.join(HERE, "homes_debug.html")


def blocked(status, text):
    """本当に止められたページか。HOME'S はふつうのページにも AWS WAF の部品を入れているので、
    目印だけでは決めない（中身がなく、目印があるときだけ）"""
    t = text or ""
    if status in (202, 405) and len(t) < 50000:
        return True
    real = "/chintai/room/" in t or "<h1" in t and len(t) > 30000
    if real:
        return False
    return S.looks_blocked(t) or any(m in t for m in BLOCK_MARKS)


def save_debug(url, status, text):
    try:
        with open(DEBUG_PAGE, "w", encoding="utf-8") as f:
            f.write("<!-- %s HTTP %s -->\n" % (url, status))
            f.write(text or "")
    except Exception:
        pass


def challenge_page(text):
    t = text or ""
    return ("challenge-container" in t or "AwsWafIntegration" in t) and "/chintai/room/" not in t and len(t) < 50000


class Browser(object):
    """本物のブラウザ（Chromium）でページを開く。確認ページはブラウザ自身がこなして読み込み直すので、それを待つ"""

    def __init__(self):
        from playwright.sync_api import sync_playwright
        self._pw = sync_playwright().start()
        try:
            self._browser = self._pw.chromium.launch(headless=True)
        except Exception:
            self._pw.stop()
            raise
        self._ctx = self._browser.new_context(locale="ja-JP", timezone_id="Asia/Tokyo")
        self._ctx.route("**/*", self._route)
        self.page = self._ctx.new_page()
        self.status = None
        self.passed = 0
        self.page.on("response", self._on_response)

    @staticmethod
    def _route(route):
        # 画像・動画・フォントは読まない（相手の負担を減らす）
        if route.request.resource_type in ("image", "media", "font"):
            return route.abort()
        return route.continue_()

    def _on_response(self, resp):
        try:
            if resp.request.resource_type == "document" and resp.frame == self.page.main_frame:
                self.status = resp.status
        except Exception:
            pass

    def _content(self):
        for _ in range(10):
            try:
                return self.page.content()
            except Exception:
                time.sleep(1)  # 読み込み直しの途中
        return ""

    def _settle(self):
        try:
            self.page.wait_for_load_state("load", timeout=15000)
        except Exception:
            pass

    def get(self, url):
        self.status = None
        resp = self.page.goto(url, wait_until="domcontentloaded", timeout=60000)
        status = resp.status if resp is not None else self.status
        self._settle()
        html = self._content()
        waited = 0
        while challenge_page(html) and waited < 45:
            time.sleep(3)
            waited += 3
            html = self._content()
        if waited and not challenge_page(html):
            self.passed += 1
            try:
                self.page.wait_for_load_state("domcontentloaded", timeout=20000)
            except Exception:
                pass
            self._settle()
            html = self._content()
            status = self.status or 200
        return status, html

    def close(self):
        for f in (self._ctx.close, self._browser.close, self._pw.stop):
            try:
                f()
            except Exception:
                pass


BROWSER = [None]


def start_browser():
    mode = os.environ.get("HH_HOMES_FETCH", "auto")
    if mode == "http":
        return
    try:
        BROWSER[0] = Browser()
        say("   ブラウザ（Chromium）で読む")
    except ImportError:
        if mode == "browser":
            say("Playwright が入っていない（入れ方は tools/README.md）")
            sys.exit(1)
    except Exception as e:
        say("   ブラウザを起動できへんかった（%s）" % str(e).splitlines()[0][:200])
        if mode == "browser":
            sys.exit(1)
        say("   ブラウザなしで読む")


def stop_browser():
    if BROWSER[0] is not None:
        if BROWSER[0].passed:
            say("   確認ページ：%d回（ブラウザがこなした）" % BROWSER[0].passed)
        BROWSER[0].close()
        BROWSER[0] = None


def fetch_page(url):
    if BROWSER[0] is not None:
        return BROWSER[0].get(url)
    return S.fetch(url, headers={
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Referer": ORIGIN + "/"})


def homes_get(url):
    """ページを取る。間隔をあけ、止められたら S.Blocked を投げる。読めないページは None"""
    for attempt in range(3):
        gap = random.uniform(*S.WAIT) - (time.time() - _last[0])
        if gap > 0:
            time.sleep(gap)
        try:
            status, text = fetch_page(url)
        except SystemExit:
            raise
        except Exception as e:
            _last[0] = time.time()
            say("    通信エラー（%s）。少し待ってやり直す" % e)
            time.sleep(10)
            continue
        _last[0] = time.time()
        if blocked(status, text):
            save_debug(url, status, text)
            if status == 405 or "captcha" in (text or "").lower():
                why = "CAPTCHA（人の確認）が出た。解かずに止める"
            elif BROWSER[0] is not None:
                why = "ブラウザでも確認ページから進めへんかった"
            else:
                why = "確認ページが出た（Playwright を入れるとブラウザで読める。tools/README.md）"
            raise S.Blocked("HOME'Sに機械的なアクセスと判定された：%s（HTTP %s・%d文字。中身は tools/homes_debug.html）"
                            % (why, status, len(text or "")))
        if status == 200:
            return text
        if status in (404, 410):
            return None
        if status == 403:
            save_debug(url, status, text)
            raise S.Blocked("HOME'Sにアクセスを断られた（HTTP 403）")
        if status in (429, 503):
            wait = 40 * (attempt + 1)
            say("    混み合っているみたい。%d秒待ってやり直す" % wait)
            time.sleep(wait)
            continue
        say("    HTTP %s。やり直す" % status)
        time.sleep(5)
    return None


def list_url(pref, slug, crit, madori, page):
    money = ("%.1f" % (crit["maxTotal"] / 10000.0)).rstrip("0").rstrip(".")
    params = [("cond[monthmoneyroomh]", money), ("cond[walkminutesh]", str(crit["maxWalk"]))]
    params += [("cond[madori][%s]" % m, m) for m in madori]
    if page > 1:
        params.append(("page", str(page)))
    return "%s/chintai/%s/%s/list/?%s" % (ORIGIN, pref, slug, parse.urlencode(params))


# ---------------------------------------------------------------- 文字の読み取り

def layout_ok(layout, layouts):
    """2SLDK は 2LDK として扱う（S＝納戸つき）"""
    if not layouts:
        return True
    return layout in layouts or re.sub(r"^(\d+)S", r"\1", layout) in layouts


def age_text(text):
    t = C.nfkc(text or "")
    if "新築" in t:
        return "新築"
    m = re.search(r"築?\s*(\d+)\s*年", t)
    return "築%d年" % int(m.group(1)) if m else ""


def split_access(text):
    t = C.nfkc(text or "").replace("「", "").replace("」", "")
    return [C.squash(m.group(1)) for m in re.finditer(r"(\S.*?徒歩\s*\d+\s*分)", t)]


def after_label(lines, label):
    """「所在地」などの見出しの後ろの文字（同じ行か、次の行から）"""
    for i, line in enumerate(lines):
        if not line.startswith(label):
            continue
        rest = line[len(label):].lstrip(":： ").strip()
        if rest:
            return rest
        vals = []
        for nxt in lines[i + 1:i + 6]:
            if any(nxt.startswith(l) for l in LABELS):
                break
            vals.append(nxt)
        return " ".join(vals)
    return ""


def near_of(access_lines, crit):
    out = []
    for line in access_lines or []:
        a = C.parse_access(line.replace("「", "").replace("」", ""))
        if not a:
            continue
        ln, st, walk = a
        if st in crit["stations"] and walk <= crit["maxWalk"]:
            if not any(o["station"] == st and o["walk"] <= walk for o in out):
                out = [o for o in out if o["station"] != st]
                out.append({"station": st, "walk": walk, "line": ln})
    return sorted(out, key=lambda o: o["walk"])


def has_bath_dryer(equipment):
    return bool(re.search(r"浴室[^\s、,/・]{0,6}乾燥", C.nfkc(equipment or "")))


# ---------------------------------------------------------------- 一覧ページ

def _ancestor(node, tag):
    n = node.parent
    while n is not None:
        if n.tag == tag:
            return n
        n = n.parent
    return None


def _has_room_link(n):
    return any(x.tag == "a" and ROOM_HREF.search(x.attrs.get("href", "")) for x in n.walk())


def _title_text(n):
    """建物名の見出しなら、その文字（「賃貸マンション」は外す）。違えば空"""
    if n.tag not in ("h2", "h3", "h4", "p", "div", "span", "a", "li", "dt", "strong"):
        return ""
    t = S.text_of(n)
    if not t or len(t) > 120 or not BUILDING_PREFIX.match(t) or "所在地" in t:
        return ""
    name = BUILDING_PREFIX.sub("", t).strip()
    if len(name) < 2 or name[0] in "・/(（" or re.search(r"一覧|検索|特集|を探す", name):
        return ""
    return name


def title_before(box, anchor):
    """box の中で anchor（部屋の表）より前にある一番近い建物名の要素。表の中は見ない"""
    found = [None]

    def walk(n):
        for c in n.children:
            if isinstance(c, str):
                continue
            if c is anchor:
                return True
            if c.tag in S.SKIP or (c.tag == "table" and _has_room_link(c)):
                continue
            if _title_text(c):
                inner = [d for d in c.walk() if _title_text(d)]
                if not inner:
                    found[0] = c
                    continue
            if walk(c):
                return True
        return False

    walk(box)
    return found[0]


def segment_lines(box, start, end):
    """start（建物名）から end（部屋の表）までの文字を行で返す。部屋の表は読まない"""
    parts = []
    on = [start is None]

    def walk(n):
        for c in n.children:
            if c is end:
                return True
            if isinstance(c, str):
                if on[0]:
                    parts.append(c)
                continue
            if c is start:
                on[0] = True
            if c.tag in S.SKIP or (c.tag == "table" and _has_room_link(c)):
                continue
            if c.tag in S.BLOCK and on[0]:
                parts.append("\n")
            if walk(c):
                return True
            if c.tag in S.BLOCK and on[0]:
                parts.append("\n")
        return False

    walk(box)
    return [C.squash(l) for l in C.nfkc("".join(parts)).split("\n") if C.squash(l)]


def parse_building(box, anchor):
    title = title_before(box, anchor)
    lines = segment_lines(box, title, anchor)
    name = _title_text(title) if title is not None else ""
    access = split_access(after_label(lines, "交通"))
    if not access:
        access = split_access(" ".join(l for l in lines if "徒歩" in l))
    age_floor = after_label(lines, "築年数/階数") or after_label(lines, "築年数")
    floors = S.floors_of(age_floor) if age_floor else None
    if floors is None:
        floors = S.floors_of(" ".join(lines))
    return {"name": name, "address": after_label(lines, "所在地"), "access": access,
            "age": age_text(age_floor), "floors": floors}


EMPTY_BUILDING = {"name": "", "address": "", "access": [], "age": "", "floors": None}
PRICE_RE = re.compile(r"([\d.]+)\s*万円\s*/\s*([\d,.]+\s*万?円|[-－―]|無料?|なし)")


def _row_of(a):
    """部屋のリンクを含む1行（表の行。表でなければ、家賃が書いてある一番近い要素）"""
    tr = _ancestor(a, "tr")
    if tr is not None:
        return tr
    n = a.parent
    while n is not None and n.tag != "#root":
        if PRICE_RE.search(S.text_of(n)):
            links = set(m.group(1) for x in n.walk() if x.tag == "a"
                        for m in [ROOM_HREF.search(x.attrs.get("href", ""))] if m)
            return n if len(links) <= 1 else None
        n = n.parent
    return None


def parse_row(row):
    text = S.text_of(row)
    m = PRICE_RE.search(text)
    if not m:
        return None
    rent = int(round(float(m.group(1)) * 10000))
    fee = S.yen(m.group(2)) if "円" in m.group(2) and "無" not in m.group(2) else 0
    rest = text[m.end():]
    dm = re.match(r"\s*(\S+?)\s*/\s*(\S+?)\s*/", rest)
    lay = S.LAYOUT_RE.search(rest) or re.search(r"ワンルーム", rest)
    am = re.search(r"([\d.]+)\s*(?:m2|㎡|m\^2)", text)
    floor = None
    for td in row.kids("td", "th"):
        t = S.text_of(td)
        if "万円" in t:
            continue
        fm = FLOOR_RE.search(t)
        if fm:
            floor = S.floor_of(fm.group(1))
            break
    if floor is None:
        fm = FLOOR_RE.search(text[:m.start()]) or FLOOR_RE.search(text)
        if fm:
            floor = S.floor_of(fm.group(1))
    return {
        "rent": rent, "fee": fee,
        "deposit": dm.group(1) if dm else "-", "keyMoney": dm.group(2) if dm else "-",
        "layout": (lay.group(0) if lay else "").upper().replace("ワンルーム", "1R"),
        "area": float(am.group(1)) if am else None, "floor": floor,
        "teiki": "定期借家" in text,
    }


def parse_list(html):
    root = S.dom(html)
    rooms, seen, blocks = [], set(), {}
    stats = {"links": 0, "rows": 0, "noBuilding": 0}
    for a in root.find_all(tag="a"):
        m = ROOM_HREF.search(a.attrs.get("href", ""))
        if not m or m.group(1) in seen:
            continue
        h = m.group(1)
        seen.add(h)
        stats["links"] += 1
        row = _row_of(a)
        r = parse_row(row) if row is not None else None
        if not r:
            continue
        stats["rows"] += 1
        anchor = _ancestor(row, "table") if row.tag == "tr" else None
        if anchor is None:
            anchor = row
        if id(anchor) not in blocks:
            box = anchor.parent
            while box is not None and title_before(box, anchor) is None:
                box = box.parent
            blocks[id(anchor)] = parse_building(box, anchor) if box is not None else None
        b = blocks[id(anchor)]
        if b is None:
            stats["noBuilding"] += 1
            b = dict(EMPTY_BUILDING)
        r.update({"hash": h, "url": "%s/chintai/room/%s/" % (ORIGIN, h), "building": b})
        rooms.append(r)
    nxt = False
    for a in root.find_all(tag="a") + root.find_all(tag="link"):
        t = S.text_of(a)
        if "next" in a.attrs.get("rel", "") or t.startswith("次へ") or t.startswith("次のページ") or t in (">", "»"):
            nxt = True
    hm = re.search(r"([\d,]+)\s*件\s*[（(]\s*総物件数", S.text_of(root))
    return rooms, {"next": nxt, "hit": int(hm.group(1).replace(",", "")) if hm else None}, stats


def debug_chain(html):
    """最初の部屋リンクから上の要素を並べる（読み取りがうまくいかないときの手がかり）"""
    root = S.dom(html)
    for a in root.find_all(tag="a"):
        if ROOM_HREF.search(a.attrs.get("href", "")):
            out, n = [], a
            for _ in range(10):
                if n is None or n.tag == "#root":
                    break
                out.append("%s.%s「%s」" % (n.tag, ".".join(n.classes()[:3]), S.text_of(n)[:30]))
                n = n.parent
            return out
    return []


# ---------------------------------------------------------------- 部屋ページ

HOMES_ROOM_RE = re.compile(r"(リビングダイニングキッチン|ダイニングキッチン|リビングダイニング|キッチン|洋室|和室|"
                           r"サービスルーム|納戸|SLDK|LDK|DK|LD|K|洋|和|S)\s*([\d.]+)\s*(?:帖|畳|J)?")
HOMES_ROOM_NAME = {"リビングダイニングキッチン": "LDK", "ダイニングキッチン": "DK", "リビングダイニング": "LD",
                   "キッチン": "K", "洋室": "洋", "和室": "和", "サービスルーム": "S", "納戸": "S"}


def parse_rooms_homes(text):
    t = C.nfkc(text or "")
    m = re.search(r"\((.*)\)", t)
    out = []
    for name, jo in HOMES_ROOM_RE.findall(m.group(1) if m else t):
        try:
            v = float(jo)
        except ValueError:
            continue
        out.append({"name": HOMES_ROOM_NAME.get(name, name), "jo": int(v) if v == int(v) else v})
    return out


def kanji_burners(text):
    t = C.nfkc(text or "")
    for k, v in (("一口", "1口"), ("二口", "2口"), ("三口", "3口"), ("四口", "4口")):
        t = t.replace(k, v)
    return t


def parse_detail(html):
    root = S.dom(html)
    kv, cells = S.kv_pairs(root)
    lines = S.lines_of(root)
    title = ""
    for h in root.find_all(tag="h1"):
        t = S.text_of(h)
        if t and "LIFULL" not in t and "HOME'S" not in t:
            title = t
            break
    heads = ("物件のこだわり／設備・条件", "物件のこだわり/設備・条件", "物件のこだわり", "設備・条件", "設備・サービス")
    eq_lines = S.section_by_heading(root, heads, max_lines=30) or S.section_lines(lines, heads, max_lines=20)
    extra = [v for k, v in kv.items() if re.search(r"設備|こだわり|特徴|条件", k)]
    equipment = kanji_burners("、".join(eq_lines + extra))
    bath = ("ok" if has_bath_dryer(equipment) else "none") if equipment else None

    madori = S.kv_get(kv, "間取り")
    floor_text = S.kv_get(kv, "所在階/階数", "所在階", "階数", "階建")
    fm = re.search(r"(\d+)\s*階\s*/", C.nfkc(floor_text))
    bm = re.search(r"(\d{4})\s*年\s*(\d{1,2})\s*月", C.nfkc(S.kv_get(kv, "築年月")))
    dk = [x.strip() for x in C.nfkc(S.kv_get(kv, "敷金/礼金")).split("/")]
    contract = S.kv_get(kv, "契約期間")
    if "定期借家" not in contract and any("定期借家" in v for v in kv.values()):
        contract = (contract + " 定期借家").strip()
    facing = S.kv_get(kv, "主要採光面", "向き")
    available = S.kv_get(kv, "入居可能時期", "入居時期")
    supers = []
    for m in re.finditer(r"【スーパー】\s*(.+?)\s*まで\s*([\d,]+)\s*m", C.nfkc("\n".join(lines))):
        supers.append({"text": m.group(1).strip()[:40], "m": int(m.group(2).replace(",", ""))})
    cell = cells.get("交通")
    access = S.lines_of(cell) if cell is not None else []
    if len(access) <= 1:
        access = split_access(" ".join(access)) or access
    return {
        "ok": bool(kv),
        "title": re.split(r"[（(]", title)[0].strip(),
        "address": re.sub(r"\s*(地図を見る|周辺地図|地図).*$", "", S.kv_get(kv, "所在地")),
        "access": access,
        "roomsText": madori,
        "rooms": parse_rooms_homes(madori),
        "floor": int(fm.group(1)) if fm else None,
        "floorText": floor_text,
        "floors": S.floors_of(floor_text),
        "built": "%s-%02d" % (bm.group(1), int(bm.group(2))) if bm else "",
        "facing": "" if facing in ("-", "") else facing,
        "available": "即入居可" if available.startswith("即") else available,
        "contract": contract,
        "updated": S.kv_get(kv, "情報更新日", "更新日"),
        "deposit": dk[0] if len(dk) > 0 else "",
        "keyMoney": dk[1] if len(dk) > 1 else "",
        "bathDryer": bath,
        "burners": S.burners_of(equipment),
        "equipment": equipment[:800],
        "supermarkets": supers[:5],
    }


# ---------------------------------------------------------------- 本体

def load_json(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def save_json(path, obj, indent=None):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=indent)
        f.write("\n")
    os.replace(tmp, path)


def collect(crit, conf, check):
    """各駅の一覧を読む → {hash: 部屋}, 読めた駅, 問題"""
    madori_map = conf.get("madori") or {}
    madori = [madori_map.get(re.sub(r"^(\d+)S", r"\1", l)) for l in crit["layouts"]]
    if not madori or not all(madori):
        madori = []
    pref = conf.get("pref", "osaka")
    rooms, problems, searched = {}, [], []
    for st in crit["stations"]:
        slug = (conf.get("stations") or {}).get(st)
        if not slug:
            problems.append("HOME'Sの駅ページが未登録：%s" % st)
            say("   ※ %s はHOME'Sの駅ページが未登録（tools/homes_stations.json に足す）" % st)
            continue
        links, ok = 0, False
        for page in range(1, (1 if check else MAX_PAGES) + 1):
            html = homes_get(list_url(pref, slug, crit, madori, page))
            if html is None:
                problems.append("%s の%dページ目が読めへんかった" % (st, page))
                break
            got, info, stats = parse_list(html)
            ok = True
            links += stats["links"]
            fresh = [r for r in got if r["hash"] not in rooms]
            for r in got:
                rooms.setdefault(r["hash"], r)
            if check:
                say("   %s：ヒット%s件／部屋のリンク%d／読めた行%d／建物が分からん行%d"
                    % (st, info["hit"] if info["hit"] is not None else "?", stats["links"], stats["rows"],
                       stats["noBuilding"]))
                for r in got[:2]:
                    b = r["building"]
                    say("     例）%s｜%s｜%s｜%s階 %s %s㎡ %s円+%s円 %s"
                        % (b["name"][:20] or "建物名?", b["address"][:16] or "住所?", (b["access"] or ["交通?"])[0][:26],
                           r["floor"], r["layout"] or "間取り?", r["area"], r["rent"], r["fee"], b["age"] or "築年数?"))
                if not got:
                    chain = debug_chain(html)
                    say("     手がかり：%s" % (" ← ".join(chain) if chain else "部屋のリンクが見つからない（%d文字）" % len(html)))
            else:
                say("   %s %dページ目：%d室" % (st, page, len(got)))
            more = info["next"] or (info["hit"] is not None and links < info["hit"])
            if not fresh or not more:
                break
        if ok:
            searched.append(st)
    return rooms, searched, problems


def main():
    check = "--check" in sys.argv
    cond = load_json(COND, None)
    conf = load_json(STATIONS, None)
    if cond is None or conf is None:
        say("data/conditions.json か tools/homes_stations.json が読めへん")
        sys.exit(1)
    crit = C.search_limits(cond)
    say("HOME'Sを探すで")
    say("   候補駅：%s／%s／%d階以上／徒歩%d分以内／%s%d万円以下"
        % ("・".join(crit["stations"]), "・".join(crit["layouts"]), crit["minFloor"], crit["maxWalk"],
           "管理費込み" if crit["withFee"] else "家賃", crit["maxTotal"] // 10000))
    start_browser()
    try:
        rooms, searched, problems = collect(crit, conf, check)
    except S.Blocked as e:
        say("止まった：%s。data/raw/homes.json は書き換えへん" % e)
        sys.exit(2)
    if not searched:
        say("どの駅も読めへんかった。data/raw/homes.json は書き換えへん")
        sys.exit(2)

    # 手元でも条件を確かめ、同じ部屋（同じ建物・階・広さ・家賃）の重複掲載はまとめる
    keep, dup, dropped, sigs = [], 0, {}, set()
    for r in rooms.values():
        b = r["building"]
        why = None
        if not layout_ok(r["layout"], crit["layouts"]):
            why = "間取り"
        elif r["floor"] is None or r["floor"] < crit["minFloor"]:
            why = "階"
        elif r["rent"] + (r["fee"] if crit["withFee"] else 0) > crit["maxTotal"]:
            why = "家賃"
        elif b["access"] and not near_of(b["access"], crit):
            why = "駅から遠い"
        if why:
            dropped[why] = dropped.get(why, 0) + 1
            continue
        sig = (C.addr_key(b["address"]) or C.name_key(b["name"]) or r["hash"], r["floor"], round(r["area"] or 0, 2),
               r["rent"] + r["fee"])
        if sig in sigs:
            dup += 1
            continue
        sigs.add(sig)
        keep.append(r)
    say("   条件に合う部屋：%d室（同じ部屋の重複掲載 %d件はまとめた／外した：%s）"
        % (len(keep), dup, "、".join("%s %d" % kv for kv in dropped.items()) or "なし"))

    cache = load_json(CACHE, {})
    now = time.time()
    cache = dict((k, v) for k, v in cache.items() if now - v.get("_at", 0) < CACHE_DAYS * 86400)
    unread = [r for r in keep if r["hash"] not in cache]
    todo = unread[:1 if check else MAX_DETAILS]
    say("   部屋ページを確認：%d室（覚えている %d室は読まない）" % (len(todo), len(keep) - len(unread)))
    stopped = None
    for i, r in enumerate(todo):
        try:
            html = homes_get(r["url"])
        except S.Blocked as e:
            stopped = str(e)
            say("   止まった：%s。部屋ページの確認はここまで" % e)
            break
        if html is None:
            continue
        d = parse_detail(html)
        d["_at"] = now
        cache[r["hash"]] = d
        if check:
            say("   部屋ページの例：%s" % json.dumps(dict((k, d.get(k)) for k in (
                "title", "address", "access", "rooms", "floor", "floors", "built", "bathDryer", "burners",
                "supermarkets", "available", "contract")), ensure_ascii=False))
        elif (i + 1) % 20 == 0:
            say("   …%d室" % (i + 1))
            save_json(CACHE, cache)
    if len(unread) > len(todo) and not check:
        say("   ※ 残り%d室は次回に確認する" % (len(unread) - len(todo)))
    save_json(CACHE, cache)
    if check:
        say("確認だけで終わり（data/raw/homes.json は書き換えてない）")
        return

    out = []
    for r in keep:
        d = dict(cache.get(r["hash"]) or {})
        d.pop("_at", None)
        b = r["building"]
        access = b["access"] or d.get("access") or []
        near = near_of(access, crit) or near_of(d.get("access"), crit)
        if not near:
            continue
        name = b["name"] or d.get("title") or ""
        out.append({
            "id": r["hash"], "propertyId": "homes-" + r["hash"][:12], "url": r["url"],
            "name": name, "nameGeneric": C.is_generic(name),
            "address": b["address"] or d.get("address") or "",
            "access": access, "near": near,
            "rent": r["rent"], "fee": r["fee"], "deposit": r["deposit"], "keyMoney": r["keyMoney"],
            "layout": r["layout"], "area": r["area"], "floor": r["floor"],
            "floors": b["floors"] or d.get("floors"), "age": b["age"],
            "notes": ["定期借家"] if r["teiki"] and "定期借家" not in (d.get("contract") or "") else [],
            "detail": d,
        })

    # 今回読めなかった駅の、前回までの手入力データは残す
    old = load_json(OUT, {})
    legacy = [p for p in old.get("legacy") or []
              if not any(n.get("station") in searched for n in p.get("near") or [])]
    legacy_ex = [x for x in old.get("legacyExcluded") or []
                 if not any(C.nfkc(x.get("summary", "")).startswith(s + " ") for s in searched)]
    if stopped:
        problems.append("部屋ページの確認が途中で止まった（%s）" % stopped)
    payload = {
        "source": "LIFULL HOME'S",
        "fetchedAt": datetime.datetime.now(JST).strftime("%Y-%m-%dT%H:%M:%S+09:00"),
        "criteria": crit,
        "stationsSearched": searched,
        "problems": problems,
        "rooms": out,
        "legacy": legacy,
        "legacyExcluded": legacy_ex,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    save_json(OUT, payload, indent=1)
    say("書き出した：data/raw/homes.json（%d室、部屋ページを読めた %d室%s）"
        % (len(out), sum(1 for x in out if x["detail"]),
           "、前回からの手入力 %d件" % (len(legacy) + len(legacy_ex)) if legacy or legacy_ex else ""))
    if problems:
        say("   ※ %s" % "／".join(problems))


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        say("\n途中で止めた。")
        sys.exit(130)
    finally:
        stop_browser()
