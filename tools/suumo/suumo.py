#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SUUMOで部屋さがしの候補を探すプログラム（iPhoneの a-Shell 用）  HH_SUUMO_SCRIPT

  PC・サーバー（リポジトリのクローンの中）：
    python3 tools/suumo/suumo.py          … 探して data/raw/suumo.json に書く（tools/run.sh が毎日これを使う）
    python3 tools/suumo/suumo.py --check  … SUUMOが読めるかだけ確かめる（各路線1ページ）
    python3 tools/suumo/suumo.py --stats  … 候補駅の2DK・2LDKの家賃の平均・中央値を出す（家賃の上限・階の条件なし）
  iPhone（a-Shell）：
    python3 suumo.py --upload   … 探して、結果を GitHub の data/raw/suumo.json に送る

・条件と候補駅は、サイトの data/conditions.json をそのまま使う
・駅の番号は tools/suumo/stations.json
・サイトに載っている部屋（HOME'S・SUUMOとも）と同じ部屋は外す
・標準ライブラリだけで動く（pip で何か入れる必要はない）
"""

import base64
import datetime
import json
import os
import random
import re
import ssl
import sys
import time
import unicodedata
from html.parser import HTMLParser
from urllib import error, parse, request

VERSION = "2026-12-08.2"
REPO = "mamoru1126/house_hunting"
BRANCH = "master"
RAW = os.environ.get("HH_RAW_BASE", "https://raw.githubusercontent.com/%s/%s/" % (REPO, BRANCH))
SELF_URL = RAW + "tools/suumo/suumo.py"
SUUMO = os.environ.get("HH_SUUMO_ORIGIN", "https://suumo.jp")
LIST_PATH = "/jj/chintai/ichiran/FR301FC001/"
API = os.environ.get("HH_GITHUB_API", "https://api.github.com")

try:
    HERE = os.path.dirname(os.path.abspath(__file__))
except NameError:
    HERE = os.getcwd()
RESULT_FILE = os.path.join(HERE, "suumo_result.txt")
CACHE_FILE = os.path.join(HERE, "suumo_cache.json")
CONFIG_FILE = os.path.join(HERE, "suumo_config.json")
REPO_ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
IN_CLONE = os.path.isdir(os.path.join(REPO_ROOT, ".git")) and os.path.isdir(os.path.join(REPO_ROOT, "data"))
CLONE_RAW = os.path.join(REPO_ROOT, "data", "raw", "suumo.json")

WAIT = (2.5, 4.0)          # SUUMOへのアクセスの間隔（秒）
if os.environ.get("HH_WAIT") is not None:
    WAIT = (float(os.environ["HH_WAIT"]), float(os.environ["HH_WAIT"]))
MAX_PAGES = 15             # 1路線あたりの最大ページ数（1ページ50棟）
MAX_DETAILS = 300          # 1回で詳しく見る部屋の最大数（残りは次回）
CACHE_DAYS = 30

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 "
      "(KHTML, like Gecko) Version/17.5 Safari/605.1.15")

# SUUMOの間取りの番号（md）
MD = {"1R": "01", "1K": "02", "1DK": "03", "1LDK": "04", "2K": "05", "2DK": "06",
      "2LDK": "07", "3K": "08", "3DK": "09", "3LDK": "10", "4K": "11", "4DK": "12", "4LDK": "13"}
RENT_GRID = [3.0, 3.5, 4.0, 4.5, 5.0, 5.5, 6.0, 6.5, 7.0, 7.5, 8.0, 8.5, 9.0, 9.5, 10.0, 10.5,
             11.0, 11.5, 12.0, 12.5, 13.0, 13.5, 14.0, 14.5, 15.0, 15.5, 16.0, 16.5, 17.0, 17.5,
             18.0, 18.5, 19.0, 19.5, 20.0, 25.0, 30.0, 35.0, 50.0, 100.0]
WALK_GRID = [1, 3, 5, 7, 10, 15, 20]

CERT_HELP = """
通信の証明書が確認できへんかった。
a-Shell で次のコマンドを1回だけ実行してから、もう一度動かしてな。

pip install certifi
"""


try:
    sys.stdout.reconfigure(errors="replace")
except Exception:
    pass


def say(*args):
    print(*args)
    sys.stdout.flush()


def nfkc(s):
    return unicodedata.normalize("NFKC", s or "")


def squash(s):
    return re.sub(r"\s+", " ", s or "").strip()


# ---------------------------------------------------------------- 通信

class Blocked(Exception):
    pass


_ctx = []


def ssl_ctx():
    if not _ctx:
        try:
            import certifi  # noqa: F401
            _ctx.append(ssl.create_default_context(cafile=certifi.where()))
        except Exception:
            _ctx.append(ssl.create_default_context())
    return _ctx[0]


def fetch(url, headers=None, data=None, method=None, timeout=40):
    """(status, text) を返す。証明書エラーのときは案内を出して止める。"""
    h = {"User-Agent": UA, "Accept-Language": "ja,en;q=0.8"}
    if headers:
        h.update(headers)
    req = request.Request(url, data=data, headers=h, method=method)
    try:
        ctx = ssl_ctx() if url.startswith("https") else None
        with request.urlopen(req, timeout=timeout, context=ctx) as r:
            raw = r.read()
            cs = r.headers.get_content_charset() or "utf-8"
            return r.status, raw.decode(cs, errors="replace")
    except error.HTTPError as e:
        try:
            body = e.read().decode("utf-8", errors="replace")
        except Exception:
            body = ""
        return e.code, body
    except error.URLError as e:
        if "CERTIFICATE_VERIFY_FAILED" in str(e.reason):
            raise SystemExit(CERT_HELP)
        raise


def fetch_json(url):
    sep = "&" if "?" in url else "?"
    status, text = fetch(url + sep + "t=%d" % int(time.time()), headers={"Accept": "application/json"})
    if status != 200:
        raise SystemExit("読み込めへんかった（%s, HTTP %s）" % (url, status))
    return json.loads(text)


def looks_blocked(text):
    t = text or ""
    return ("token.awswaf.com" in t or "AwsWafIntegration" in t or "challenge-container" in t
            or "aws-waf-token" in t)


_last = [0.0]


def suumo_get(url):
    """SUUMOのページを取る。間隔をあけ、止められたら Blocked を投げる。"""
    for attempt in range(3):
        gap = random.uniform(*WAIT) - (time.time() - _last[0])
        if gap > 0:
            time.sleep(gap)
        try:
            status, text = fetch(url, headers={
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "Referer": SUUMO + "/"})
        except SystemExit:
            raise
        except Exception as e:
            _last[0] = time.time()
            say("    通信エラー（%s）。少し待ってやり直す" % e)
            time.sleep(10)
            continue
        _last[0] = time.time()
        if looks_blocked(text):
            raise Blocked("SUUMOに機械的なアクセスと判定された")
        if status == 200:
            return text
        if status in (404, 410):
            return None
        if status == 403:
            raise Blocked("SUUMOにアクセスを断られた（HTTP 403）")
        if status in (429, 503):
            wait = 40 * (attempt + 1)
            say("    混み合っているみたい。%d秒待ってやり直す" % wait)
            time.sleep(wait)
            continue
        say("    HTTP %s。やり直す" % status)
        time.sleep(5)
    return None


# ---------------------------------------------------------------- 小さなHTML解析

VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param",
        "source", "track", "wbr"}
SKIP = {"script", "style", "noscript", "template", "svg"}
BLOCK = {"div", "p", "li", "tr", "td", "th", "dt", "dd", "h1", "h2", "h3", "h4", "h5", "h6",
         "table", "tbody", "thead", "tfoot", "ul", "ol", "dl", "section", "article", "header",
         "footer", "nav", "form", "caption", "br", "hr", "aside", "main", "figure", "figcaption"}


class Node(object):
    __slots__ = ("tag", "attrs", "children", "parent")

    def __init__(self, tag, attrs, parent):
        self.tag = tag
        self.attrs = dict((k, v or "") for k, v in attrs)
        self.children = []
        self.parent = parent

    def classes(self):
        return self.attrs.get("class", "").split()

    def walk(self):
        stack = list(reversed(self.children))
        while stack:
            n = stack.pop()
            if isinstance(n, Node):
                yield n
                stack.extend(reversed(n.children))

    def find_all(self, tag=None, cls=None):
        out = []
        for n in self.walk():
            if tag and n.tag != tag:
                continue
            if cls and cls not in n.classes():
                continue
            out.append(n)
        return out

    def find(self, tag=None, cls=None):
        for n in self.walk():
            if tag and n.tag != tag:
                continue
            if cls and cls not in n.classes():
                continue
            return n
        return None

    def kids(self, *tags):
        return [c for c in self.children if isinstance(c, Node) and (not tags or c.tag in tags)]


class DomBuilder(HTMLParser):
    def __init__(self):
        HTMLParser.__init__(self, convert_charrefs=True)
        self.root = Node("#root", [], None)
        self.cur = self.root

    def _close_implied(self, tag):
        c = self.cur
        if tag == "li" and c.tag == "li":
            self.cur = c.parent
        elif tag in ("td", "th") and c.tag in ("td", "th"):
            self.cur = c.parent
        elif tag == "tr":
            if c.tag in ("td", "th"):
                c = c.parent
                self.cur = c
            if c.tag == "tr":
                self.cur = c.parent
        elif tag in ("dt", "dd") and c.tag in ("dt", "dd"):
            self.cur = c.parent
        elif tag == "p" and c.tag == "p":
            self.cur = c.parent
        elif tag == "option" and c.tag == "option":
            self.cur = c.parent

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        self._close_implied(tag)
        node = Node(tag, attrs, self.cur)
        self.cur.children.append(node)
        if tag not in VOID:
            self.cur = node

    def handle_startendtag(self, tag, attrs):
        self.cur.children.append(Node(tag.lower(), attrs, self.cur))

    def handle_endtag(self, tag):
        tag = tag.lower()
        n = self.cur
        while n is not None and n.tag != tag:
            n = n.parent
        if n is not None and n.parent is not None:
            self.cur = n.parent

    def handle_data(self, data):
        if data:
            self.cur.children.append(data)


def dom(html):
    b = DomBuilder()
    b.feed(html or "")
    b.close()
    return b.root


def _collect(node, parts, nl):
    for c in node.children:
        if isinstance(c, str):
            parts.append(c)
        elif c.tag not in SKIP:
            if c.tag in BLOCK:
                parts.append(nl)
            _collect(c, parts, nl)
            if c.tag in BLOCK:
                parts.append(nl)


def text_of(node):
    if node is None:
        return ""
    parts = []
    _collect(node, parts, " ")
    return squash(nfkc("".join(parts)))


def lines_of(node):
    if node is None:
        return []
    parts = []
    _collect(node, parts, "\n")
    out = []
    for line in nfkc("".join(parts)).split("\n"):
        line = squash(line)
        if line:
            out.append(line)
    return out


# ---------------------------------------------------------------- 文字の読み取り

LAYOUT_RE = re.compile(r"(\d+S?(?:LDK|DK|LK|K|R))")


def yen(text):
    t = nfkc(text).replace(",", "")
    m = re.search(r"([\d.]+)\s*万", t)
    if m:
        return int(round(float(m.group(1)) * 10000))
    m = re.search(r"(\d+)\s*円", t)
    if m:
        return int(m.group(1))
    return 0


def area_of(text):
    m = re.search(r"([\d.]+)\s*(?:m|㎡)", nfkc(text))
    return float(m.group(1)) if m else None


def floor_of(token):
    t = nfkc(token)
    m = re.match(r"^\s*(B?)(\d+)", t)
    if not m:
        return None
    n = int(m.group(2))
    return -n if m.group(1) else n


def floors_of(text):
    ms = re.findall(r"(\d+)\s*階建", nfkc(text))
    return int(ms[-1]) if ms else None


def age_of(text):
    t = nfkc(text)
    if "新築" in t:
        return 0
    m = re.search(r"築\s*(\d+)\s*年", t)
    return int(m.group(1)) if m else None


def parse_access(line):
    """'地下鉄中央線/堺筋本町駅 歩4分' → (路線, 駅, 分)。バスなどは None"""
    t = nfkc(line)
    if re.search(r"(バス|車)\s*\d", t):
        return None
    m = re.search(r"^(.*?)/(.+?)駅\s*(?:歩|徒歩)\s*(\d+)\s*分", t)
    if not m:
        return None
    return squash(m.group(1)), squash(m.group(2)), int(m.group(3))


KANJI_NUM = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10}


def _kanji_to_int(s):
    if s == "十":
        return 10
    if s.startswith("十"):
        return 10 + KANJI_NUM.get(s[1:], 0)
    if s.endswith("十"):
        return KANJI_NUM.get(s[:-1], 0) * 10
    if "十" in s:
        a, b = s.split("十", 1)
        return KANJI_NUM.get(a, 0) * 10 + KANJI_NUM.get(b, 0)
    return KANJI_NUM.get(s, 0)


def addr_key(address):
    """住所を「市区町村＋町名＋丁目の数字」までにそろえる。"""
    s = nfkc(address).replace(" ", "")
    s = re.sub(r"^(大阪府|東京都|京都府|北海道|.{2,3}県)", "", s)
    s = re.sub(r"^[^\d区]*?市(?=[^\d]*?区)", "", s)
    s = re.sub(r"([一二三四五六七八九十]+)丁目", lambda m: "%d丁目" % _kanji_to_int(m.group(1)), s)
    m = re.match(r"^(.*?\D)(\d+)", s)
    if m:
        return m.group(1).replace("丁目", "") + m.group(2)
    return s.replace("丁目", "")


GENERIC_RE = re.compile(r"(駅.*(階建|徒歩|歩\d|分))|(^(賃貸)?(マンション|アパート)$)")


def is_generic(name):
    return bool(GENERIC_RE.search(nfkc(name)))


def name_key(name):
    s = nfkc(name)
    s = re.sub(r"^(賃貸)?(マンション|アパート|一戸建て|テラス・タウンハウス)\s*", "", s)
    s = re.sub(r"\s*\d+階.*$", "", s)
    s = re.sub(r"[\s・･\-ー－―‐]", "", s)
    return s.lower()


# ---------------------------------------------------------------- 一覧ページ

def parse_list(html):
    root = dom(html)
    buildings = []
    for it in root.find_all(cls="cassetteitem"):
        title = text_of(it.find(cls="cassetteitem_content-title"))
        address = text_of(it.find(cls="cassetteitem_detail-col1"))
        col2 = it.find(cls="cassetteitem_detail-col2")
        access = [text_of(x) for x in (col2.find_all(cls="cassetteitem_detail-text") if col2 else [])]
        access = [a for a in access if a]
        if not access and col2 is not None:
            access = lines_of(col2)
        col3 = text_of(it.find(cls="cassetteitem_detail-col3"))
        rooms = []
        for table in it.find_all(tag="table"):
            if "cassetteitem_other" not in table.classes():
                continue
            for tr in table.find_all(tag="tr"):
                tds = tr.kids("td")
                if not tds:
                    continue
                room = parse_row(tr, tds)
                if room:
                    rooms.append(room)
        buildings.append({
            "name": title,
            "address": address,
            "access": access,
            "age": age_of(col3),
            "ageText": col3,
            "floors": floors_of(col3),
            "rooms": rooms,
        })
    return buildings, page_info(root, html)


def parse_row(tr, tds):
    def cls_text(c):
        n = tr.find(cls=c)
        return text_of(n) if n is not None else ""

    row = text_of(tr)
    rent_t = cls_text("cassetteitem_price--rent") or cls_text("cassetteitem_other-emphasis")
    fee_t = cls_text("cassetteitem_price--administration")
    dep_t = cls_text("cassetteitem_price--deposit")
    key_t = cls_text("cassetteitem_price--gratuity")
    lay_t = cls_text("cassetteitem_madori")
    area_t = cls_text("cassetteitem_menseki")

    floor = None
    for td in tds:
        t = text_of(td)
        if re.match(r"^B?\d+(\s*-\s*B?\d+)?\s*階$", t):
            floor = floor_of(t)
            break
    if floor is None:
        m = re.search(r"(?<![\d建])(B?\d+)(?:-B?\d+)?階(?!建)", row)
        if m:
            floor = floor_of(m.group(1))

    if not rent_t:
        m = re.search(r"[\d.]+\s*万円", row)
        rent_t = m.group(0) if m else ""
    if not lay_t:
        m = LAYOUT_RE.search(row) or re.search(r"ワンルーム", row)
        lay_t = m.group(0) if m else ""
    if not area_t:
        m = re.search(r"[\d.]+\s*m\s*2?", row)
        area_t = m.group(0) if m else ""

    link = ""
    for a in tr.find_all(tag="a"):
        href = a.attrs.get("href", "")
        if re.search(r"/chintai/(jnc_|bc_)", href):
            link = parse.urljoin(SUUMO + "/", href)
            break
    if not link:
        for a in tr.find_all(tag="a"):
            href = a.attrs.get("href", "")
            if "/chintai/" in href and "詳細" in text_of(a):
                link = parse.urljoin(SUUMO + "/", href)
                break

    rent = yen(rent_t)
    if not rent:
        return None
    layout = nfkc(lay_t).replace(" ", "").upper().replace("ワンルーム", "1R")
    return {
        "floor": floor,
        "rent": rent,
        "fee": yen(fee_t),
        "deposit": squash(dep_t) or "-",
        "keyMoney": squash(key_t) or "-",
        "layout": layout,
        "area": area_of(area_t),
        "url": link,
    }


def page_info(root, html):
    info = {"hit": None, "next": False, "error": None}
    t = html or ""
    if "必要な情報が不足" in t:
        info["error"] = "検索条件の番号がおかしい（SUUMOが受け付けへんかった）"
    for n in root.walk():
        cls = " ".join(n.classes())
        if info["hit"] is None and re.search(r"(^|[-_\s])hit($|[-_\s])", cls):
            m = re.search(r"([\d,]+)\s*件", text_of(n))
            if m:
                info["hit"] = int(m.group(1).replace(",", ""))
        if n.tag == "a" and text_of(n) in ("次へ", "次へ>", "次へ »", ">"):
            info["next"] = True
    return info


def class_inventory(html):
    keys = ["cassetteitem", "cassetteitem_other", "cassetteitem_content-title", "cassetteitem_detail-col2",
            "cassetteitem_price--rent", "cassetteitem_madori", "cassetteitem_menseki", "jnc_", "pagination",
            "property_view_table", "awswaf"]
    return ", ".join("%s=%d" % (k, (html or "").count(k)) for k in keys)


# ---------------------------------------------------------------- 詳細ページ

SECTION_STOP = ("物件概要", "周辺環境", "周辺情報", "お問い合わせ", "おすすめ", "この物件を見た人", "間取り図",
                "地図", "物件の特徴", "取り扱い店舗", "ほかの部屋", "条件の近い", "PR", "部屋の特徴・設備",
                "部屋の特徴･設備", "設備・条件")


HEADING_TAGS = ("h1", "h2", "h3", "h4", "h5")


def _is_heading(n):
    return n.tag in HEADING_TAGS or any("header-title" in c or c.endswith("-title") for c in n.classes())


def _contains_heading(n):
    if _is_heading(n):
        return True
    return any(_is_heading(x) for x in n.walk())


def section_by_heading(root, heads, max_lines=6):
    """見出し要素（h2など）を探し、次の見出しまでの中身を行で返す。"""
    for h in heads:
        for n in root.walk():
            if not _is_heading(n) or n.tag == "a":
                continue
            t = text_of(n)
            if not (t == h or t.startswith(h)) or len(t) > len(h) + 12:
                continue
            node = n
            while node.parent is not None:
                sib = node.parent.children
                after = [c for c in sib[sib.index(node) + 1:] if isinstance(c, Node) or (isinstance(c, str) and c.strip())]
                if after:
                    break
                node = node.parent
            if node.parent is None:
                continue
            sib = node.parent.children
            got = []
            for c in sib[sib.index(node) + 1:]:
                if isinstance(c, str):
                    if c.strip():
                        got.append(squash(nfkc(c)))
                    continue
                if _contains_heading(c):
                    break
                got += lines_of(c)
                if len(got) >= max_lines:
                    break
            if len(" ".join(got)) >= 6:
                return got[:max_lines]
    return []


def section_lines(lines, heads, max_lines=6):
    """文字の行から見出しの後ろを取る（見出し要素が見つからないとき用）。後ろの出現ほど本文の見出し。"""
    for h in heads:
        hits = [i for i, line in enumerate(lines) if line == h or line.startswith(h)]
        for i in reversed(hits):
            rest = lines[i][len(h):].strip(" :：")
            got = [rest] if rest else []
            for nxt in lines[i + 1:i + 1 + max_lines]:
                if any(nxt == s or nxt.startswith(s) for s in SECTION_STOP):
                    break
                got.append(nxt)
            if len(" ".join(got).strip()) >= 6:
                return got
    return []


def kv_pairs(root):
    kv = {}
    cells_of = {}
    for tr in root.find_all(tag="tr"):
        cells = tr.kids("th", "td")
        i = 0
        while i < len(cells):
            if cells[i].tag == "th" and i + 1 < len(cells) and cells[i + 1].tag == "td":
                k = re.sub(r"[\s:：]", "", text_of(cells[i]))
                if k and k not in kv:
                    kv[k] = text_of(cells[i + 1])
                    cells_of[k] = cells[i + 1]
                i += 2
            else:
                i += 1
    for dl in root.find_all(tag="dl"):
        items = dl.kids("dt", "dd")
        for a, b in zip(items, items[1:]):
            if a.tag == "dt" and b.tag == "dd":
                k = re.sub(r"[\s:：]", "", text_of(a))
                if k and k not in kv:
                    kv[k] = text_of(b)
                    cells_of[k] = b
    return kv, cells_of


def kv_get(kv, *names):
    for n in names:
        if n in kv and kv[n] not in ("", "-"):
            return kv[n]
    for n in names:
        for k, v in kv.items():
            if n in k and v not in ("", "-"):
                return v
    return ""


ROOM_TOKEN = re.compile(r"(SLDK|LDK|SDK|DK|LD|K|洋|和|S|納戸|サービスルーム)\s*([\d.]+)")


def parse_rooms(text):
    rooms = []
    for name, jo in ROOM_TOKEN.findall(nfkc(text)):
        try:
            v = float(jo)
        except ValueError:
            continue
        if name in ("納戸", "サービスルーム"):
            name = "S"
        rooms.append({"name": name, "jo": int(v) if v == int(v) else v})
    return rooms


def burners_of(text):
    t = nfkc(text)
    found = []
    for pat in (r"(\d)\s*口(?:以上)?\s*(?:の)?\s*(?:ガス|IH|電気)?\s*(?:コンロ|クッキングヒーター)",
                r"(?:コンロ|クッキングヒーター)\s*[(（]?\s*(\d)\s*口"):
        found += [int(x) for x in re.findall(pat, t)]
    return max(found) if found else None


CHAINS = ("ライフ", "万代", "コノミヤ", "イオン", "マックスバリュ", "ダイエー", "グルメシティ", "フレスコ", "業務スーパー",
          "成城石井", "KOHYO", "コーヨー", "阪急オアシス", "関西スーパー", "玉出", "イズミヤ", "デイリーカナート", "ピーコック",
          "西友", "オーケー", "ロピア", "まいばすけっと", "スーパー")


def parse_detail(html):
    root = dom(html)
    kv, cells = kv_pairs(root)
    lines = lines_of(root)
    title = text_of(root.find(tag="h1"))
    eq_heads = ("部屋の特徴・設備", "部屋の特徴･設備", "設備・条件")
    equipment = " ".join(section_by_heading(root, eq_heads) or section_lines(lines, eq_heads))
    around_heads = ("周辺環境", "周辺情報")
    around = section_by_heading(root, around_heads, max_lines=24) or section_lines(lines, around_heads, max_lines=24)

    eq_all = equipment or kv_get(kv, "設備", "部屋の特徴")
    if eq_all:
        bath = "ok" if re.search(r"浴室[^\s、,/・]{0,6}乾燥", nfkc(eq_all)) else "none"
    else:
        bath = None

    floor_text = kv_get(kv, "階建", "階")
    rooms_text = kv_get(kv, "間取り詳細")
    built = kv_get(kv, "築年月")
    m = re.search(r"(\d{4})\s*年\s*(\d{1,2})\s*月", built)
    built_iso = "%s-%02d" % (m.group(1), int(m.group(2))) if m else ""
    access_lines = lines_of(cells.get("駅徒歩")) if cells.get("駅徒歩") is not None else []
    contract = kv_get(kv, "契約期間")
    if "定期借家" not in contract and any("定期借家" in v for v in kv.values()):
        contract = (contract + " 定期借家").strip()

    supers = []
    for line in around:
        for mm in re.finditer(r"(\D{1,40}?)\s*(?:まで)?\s*(?:徒歩\s*\d+\s*分)?\s*[(（]?\s*(\d[\d,]*)\s*m(?![a-z])", line):
            label = squash(mm.group(1)).strip(" :：、,()（）")
            if any(c in label for c in CHAINS):
                supers.append({"text": label[:40], "m": int(mm.group(2).replace(",", ""))})

    return {
        "ok": bool(kv or equipment),
        "title": title,
        "address": kv_get(kv, "所在地"),
        "access": access_lines,
        "roomsText": rooms_text,
        "rooms": parse_rooms(rooms_text),
        "floorText": floor_text,
        "floors": floors_of(floor_text),
        "built": built_iso,
        "facing": kv_get(kv, "向き"),
        "available": kv_get(kv, "入居"),
        "contract": contract,
        "conditions": kv_get(kv, "条件"),
        "updated": kv_get(kv, "情報更新日"),
        "deposit": kv_get(kv, "敷金"),
        "keyMoney": kv_get(kv, "礼金"),
        "bathDryer": bath,
        "burners": burners_of(eq_all),
        "equipment": eq_all[:600],
        "supermarkets": supers[:5],
    }


# ---------------------------------------------------------------- 条件と検索URL

def snap_up(v, grid):
    for g in grid:
        if g >= v:
            return g
    return None


def criteria(cond):
    th = cond.get("thresholds") or {}

    def loose(key, default):
        t = th.get(key) or {}
        v = t.get("near")
        return v if v is not None else t.get("ok", default)

    budget = cond.get("budget") or {}
    max_total = budget.get("limit") or 0
    if budget.get("near") and budget["near"] > max_total:
        max_total = budget["near"]
    stations = []
    for g in cond.get("stationGroups") or []:
        for s in g.get("stations") or []:
            if s and s not in stations:
                stations.append(s)
    return {
        "stations": stations,
        "layouts": [nfkc(x).upper() for x in (cond.get("layouts") or [])],
        "maxWalk": int(loose("walk", 10)),
        "minFloor": int(loose("floor", 3)),
        "maxTotal": int(max_total or 170000),
        "withFee": budget.get("includesFee", True) is not False,
    }


def resolve_codes(st):
    """stations.json の "ek_39541" のような駅だけの番号を、SUUMOの駅ページから「路線4桁＋駅5桁」に直す"""
    problems = []
    hints = st.get("lineHints") or {}
    lines = st.setdefault("lines", {})
    for name, codes in (st.get("stations") or {}).items():
        new = []
        for c in codes:
            m = re.match(r"^ek_(\d{5})$", c)
            if not m:
                new.append(c)
                continue
            ek5 = m.group(1)
            html = suumo_get(SUUMO + "/chintai/osaka/ek_%s/" % ek5) or ""
            found = sorted(set(re.findall(r"(?<!\d)(\d{4})" + ek5 + r"(?!\d)", html)))
            if not found:
                say("   ※ %s（%s）の路線の番号が SUUMO の駅ページから見つからへんかった" % (name, hints.get(ek5, ek5)))
                problems.append("%s（%s）の番号が見つからへん" % (name, hints.get(ek5, ek5)))
                continue
            for rn in found:
                new.append(rn + ek5)
                if rn not in lines:
                    lines[rn] = hints.get(ek5, rn)
                say("   %s（%s）の番号：%s%s（tools/suumo/stations.json に書くときはこれ）" % (name, lines[rn], rn, ek5))
        st["stations"][name] = new
    return problems


def build_queries(crit, st):
    by_line = {}
    missing = []
    for name in crit["stations"]:
        codes = (st.get("stations") or {}).get(name)
        if not codes:
            missing.append(name)
            continue
        for code in codes:
            by_line.setdefault(code[:4], []).append(code)
    area = st.get("area") or {"ar": "060", "ra": "027"}
    md = [MD.get(l) for l in crit["layouts"]]
    use_md = bool(md) and all(md)
    ct = snap_up(crit["maxTotal"] / 10000.0, RENT_GRID)
    et = snap_up(crit["maxWalk"], WALK_GRID)
    queries = []
    for rn in sorted(by_line):
        params = [("ar", area.get("ar", "060")), ("bs", "040"), ("ra", area.get("ra", "027")), ("rn", rn)]
        params += [("ek", c) for c in by_line[rn]]
        params += [("cb", "0.0"), ("ct", "%.1f" % ct if ct else "9999999")]
        if crit["withFee"]:
            params.append(("co", "1"))
        params += [("mb", "0"), ("mt", "9999999"), ("et", str(et) if et else "9999999"), ("cn", "9999999")]
        if use_md:
            params += [("md", c) for c in md]
        params += [("shkr1", "03"), ("shkr2", "03"), ("shkr3", "03"), ("shkr4", "03"),
                   ("sngz", ""), ("po1", "25"), ("pc", "50")]
        line_name = (st.get("lines") or {}).get(rn, rn)
        queries.append({"rn": rn, "line": line_name, "params": params})
    return queries, missing


def query_url(q, page):
    params = list(q["params"]) + [("page", str(page))]
    return SUUMO + LIST_PATH + "?" + parse.urlencode(params)


# ---------------------------------------------------------------- 絞り込みと重複

def near_stations(building, crit):
    out = []
    for line in building["access"]:
        a = parse_access(line)
        if not a:
            continue
        ln, stn, walk = a
        if stn in crit["stations"] and walk <= crit["maxWalk"]:
            if not any(o["station"] == stn and o["walk"] <= walk for o in out):
                out = [o for o in out if o["station"] != stn]
                out.append({"station": stn, "walk": walk, "line": ln})
    return sorted(out, key=lambda o: o["walk"])


def room_fails(room, crit):
    if crit["layouts"] and room["layout"] not in crit["layouts"] \
            and re.sub(r"^(\d+)S", r"\1", room["layout"]) not in crit["layouts"]:
        return "間取り"
    if room["floor"] is None or room["floor"] < crit["minFloor"]:
        return "階"
    total = room["rent"] + (room["fee"] if crit["withFee"] else 0)
    if total > crit["maxTotal"]:
        return "家賃"
    return None


def site_entries(data):
    entries = []
    for p in data.get("properties") or []:
        entries.append({
            "label": "%s %s" % (p.get("name", ""), p.get("unit", "")),
            "addr": addr_key(p.get("address", "")),
            "name": name_key(p.get("name", "")),
            "generic": is_generic(p.get("name", "")),
            "floor": p.get("floor"),
            "area": p.get("area"),
            "layout": nfkc(p.get("layout", "")).upper(),
            "src": "SUUMO" if "suumo.jp" in (p.get("url") or "") else "HOME'S",
            "excluded": False,
            "station": None, "walk": None,
        })
    for x in data.get("excluded") or []:
        name = nfkc(x.get("name", ""))
        summ = nfkc(x.get("summary", ""))
        fm = re.search(r"(\d+)階", name)
        am = re.search(r"([\d.]+)\s*(?:㎡|m)", summ)
        lm = LAYOUT_RE.search(summ)
        sm = re.match(r"^(\S+?)\s*徒歩\s*(\d+)\s*分", summ)
        entries.append({
            "label": name,
            "addr": "",
            "name": name_key(name),
            "generic": is_generic(name),
            "floor": int(fm.group(1)) if fm else None,
            "area": float(am.group(1)) if am else None,
            "layout": lm.group(1) if lm else "",
            "src": "外した物件",
            "excluded": True,
            "station": sm.group(1) if sm else None,
            "walk": int(sm.group(2)) if sm else None,
        })
    return entries


def find_same(room, b, entries):
    bname = name_key(b["name"])
    bgeneric = is_generic(b["name"])
    baddr = addr_key(b["address"])
    for e in entries:
        if e["floor"] is None or room["floor"] != e["floor"]:
            continue
        if e["area"] is None or room["area"] is None:
            continue
        tol = 1.0 if e["excluded"] else 0.6
        if abs(e["area"] - room["area"]) > tol:
            continue
        if e["addr"] and baddr and e["addr"] == baddr:
            return e
        if (not e["generic"]) and (not bgeneric) and e["name"] and bname and (e["name"] in bname or bname in e["name"]):
            return e
        if e["excluded"] and e["station"] and e["layout"] == room["layout"]:
            for n in b["near"]:
                if n["station"] == e["station"] and abs(n["walk"] - (e["walk"] or 0)) <= 1:
                    return e
    return None


def room_key(room, b):
    """同じ部屋の重複掲載をまとめる鍵（間取りの表記は不動産屋でばらつくので使わない）"""
    return (addr_key(b["address"]) or name_key(b["name"]), room["floor"], round(room["area"] or 0, 1))


def jnc_id(url):
    m = re.search(r"(jnc_\d+|bc_\d+)", url or "")
    if m:
        return m.group(1)
    m = re.search(r"bc=(\d+)", url or "")
    return "bc_" + m.group(1) if m else ""


# ---------------------------------------------------------------- 保存・コピー・送信

def load_json_file(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def save_json_file(path, obj):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)


def copy_to_clipboard(path):
    """Mac・Windows・Linux・a-Shell のどれでもコピーを試す。"""
    try:
        import shutil
        import subprocess
        with open(path, "rb") as f:
            data = f.read()
        if sys.platform.startswith("win"):
            cmd = ["powershell", "-NoProfile", "-Command",
                   "Get-Content -Raw -Encoding UTF8 '%s' | Set-Clipboard" % path]
            return subprocess.call(cmd) == 0
        for cmd in (["pbcopy"], ["wl-copy"], ["xclip", "-selection", "clipboard"], ["xsel", "--clipboard", "--input"]):
            if shutil.which(cmd[0]):
                pr = subprocess.Popen(cmd, stdin=subprocess.PIPE)
                pr.communicate(data)
                if pr.returncode == 0:
                    return True
    except Exception:
        pass
    if sys.platform != "darwin":
        return False
    try:
        return os.system('pbcopy < "%s"' % path) == 0   # a-Shell（iPhone）
    except Exception:
        return False


def upload(payload, token):
    url = API + "/repos/%s/contents/data/raw/suumo.json" % REPO
    headers = {"Authorization": "Bearer " + token, "Accept": "application/vnd.github+json",
               "X-GitHub-Api-Version": "2022-11-28"}
    status, body = fetch(url + "?ref=" + BRANCH, headers=headers)
    sha = None
    if status == 200:
        sha = json.loads(body).get("sha")
    elif status in (401, 403):
        return False, "トークンが使えへんかった（HTTP %s）。トークンの権限か期限を確認してな" % status
    text = json.dumps(payload, ensure_ascii=False, indent=1) + "\n"
    data = {"message": "SUUMOの結果を更新（%d室）" % len(payload["rooms"]),
            "content": base64.b64encode(text.encode("utf-8")).decode("ascii"),
            "branch": BRANCH}
    if sha:
        data["sha"] = sha
    h = dict(headers)
    h["Content-Type"] = "application/json"
    status, body = fetch(url, headers=h, data=json.dumps(data).encode("utf-8"), method="PUT")
    if status in (200, 201):
        return True, ""
    return False, "GitHubへの送信に失敗（HTTP %s）" % status


# ---------------------------------------------------------------- 自動更新

def self_update():
    if os.environ.get("HH_NO_UPDATE") or globals().get("__HH_UPDATED__"):
        return
    if IN_CLONE:
        say("（リポジトリのクローンから動かしてるので自動更新はしない。新しくするときは git pull）")
        return
    try:
        status, remote = fetch(SELF_URL + "?t=%d" % int(time.time()))
    except SystemExit:
        raise
    except Exception:
        say("（最新版の確認ができへんかった。手元の版で続ける）")
        return
    if status != 200 or "HH_SUUMO_SCRIPT" not in remote:
        return
    me = os.path.abspath(__file__) if "__file__" in globals() else None
    if not me:
        return
    try:
        with open(me, encoding="utf-8") as f:
            local = f.read()
    except Exception:
        return
    if remote.strip() == local.strip():
        return
    with open(me, "w", encoding="utf-8") as f:
        f.write(remote)
    say("プログラムを最新版に更新したで。そのまま続ける。")
    g = {"__name__": "__main__", "__file__": me, "__HH_UPDATED__": True}
    exec(compile(remote, me, "exec"), g)
    raise SystemExit(0)


# ---------------------------------------------------------------- 本体

def money(v):
    return ("%.1f" % (v / 10000.0)).rstrip("0").rstrip(".") + "万"


# ---------------------------------------------------------------- 家賃の集計（--stats）

STATS_LAYOUTS = ["2DK", "2LDK"]
STATS_MAX_PAGES = 40
CLONE_STATS = os.path.join(REPO_ROOT, "data", "raw", "suumo_rent_stats.json")


def _summary(values):
    import statistics as stt
    v = sorted(values)
    if not v:
        return {"n": 0}
    out = {"n": len(v), "mean": int(round(stt.mean(v))), "median": int(round(stt.median(v))),
           "min": v[0], "max": v[-1]}
    if len(v) >= 4:
        q = stt.quantiles(v, n=4)
        out["p25"], out["p75"] = int(round(q[0])), int(round(q[2]))
    return out


def _man(v):
    return "-" if v is None else ("%.1f万" % (v / 10000.0))


def run_stats(crit, st, problems):
    """候補駅から徒歩○分以内の2DK・2LDKを、家賃の上限・階の条件なしで全部読み、家賃の平均・中央値を出す"""
    scrit = dict(crit)
    scrit["layouts"] = list(STATS_LAYOUTS)
    queries, missing = build_queries(scrit, st)
    for q in queries:
        q["params"] = [(k, v) for k, v in q["params"] if k not in ("ct", "co")] + [("ct", "9999999")]
    say("")
    say("② SUUMOで2DK・2LDKを全部読む（家賃の上限なし・階の条件なし・徒歩%d分以内。%d路線）" % (scrit["maxWalk"], len(queries)))
    if missing:
        say("   ※ SUUMOの番号が未登録の駅（今回は数えない）：%s" % "・".join(missing))
    rooms = {}
    dup = 0
    for q in queries:
        prev_sig = None
        for page in range(1, STATS_MAX_PAGES + 1):
            html = suumo_get(query_url(q, page))
            if html is None:
                problems.append("%s %dページ目が読めへんかった" % (q["line"], page))
                break
            buildings, info = parse_list(html)
            if info["error"] or not buildings:
                if info["error"]:
                    problems.append("%s：%s" % (q["line"], info["error"]))
                break
            sig = tuple(r["url"] for b in buildings for r in b["rooms"])[:10]
            if sig == prev_sig:
                break
            prev_sig = sig
            got = 0
            for b in buildings:
                near = near_stations(b, scrit)
                if not near:
                    continue
                for r in b["rooms"]:
                    lay = re.sub(r"^(\d+)S", r"\1", r["layout"] or "")
                    if lay not in STATS_LAYOUTS or not r["rent"] or not r["area"] or r["area"] < 25:
                        continue
                    k = room_key(r, b)
                    rec = {"layout": lay, "rent": r["rent"], "fee": r["fee"] or 0, "total": r["rent"] + (r["fee"] or 0),
                           "area": r["area"], "floor": r["floor"], "station": near[0]["station"]}
                    if k in rooms:
                        dup += 1
                        if rec["total"] < rooms[k]["total"]:
                            rooms[k] = rec
                        continue
                    rooms[k] = rec
                    got += 1
            say("   %s %dページ目：%d棟、+%d室" % (q["line"], page, len(buildings), got))
            if not info["next"] and len(buildings) < 50:
                break
    recs = list(rooms.values())
    if not recs:
        say("1室も読めへんかった。この画面をClaudeに送ってな")
        sys.exit(2)

    cap = crit["maxTotal"]

    def block(xs):
        tot = [x["total"] for x in xs]
        return {
            "rent": _summary([x["rent"] for x in xs]),
            "total": _summary(tot),
            "areaMedian": _summary([x["area"] for x in xs]).get("median"),
            "underCap": round(100.0 * sum(1 for t in tot if t <= cap) / len(tot), 1) if tot else None,
        }

    result = {"layouts": {}, "floor3plus": {}, "stations": {}}
    for lay in STATS_LAYOUTS:
        xs = [x for x in recs if x["layout"] == lay]
        result["layouts"][lay] = block(xs)
        f3 = [x for x in xs if (x["floor"] or 0) >= crit["minFloor"]]
        result["floor3plus"][lay] = block(f3)
        for stn in crit["stations"]:
            ys = [x for x in xs if x["station"] == stn]
            if ys:
                tot = _summary([y["total"] for y in ys])
                result["stations"].setdefault(stn, {})[lay] = {
                    "n": len(ys), "totalMedian": tot["median"], "totalMean": tot["mean"],
                    "total": tot, "rent": _summary([y["rent"] for y in ys])}

    say("")
    say("③ 結果（同じ部屋の重複掲載 %d件はまとめた）" % dup)
    say("   候補駅：%s／徒歩%d分以内／家賃の上限なし" % ("・".join(s for s in crit["stations"] if s not in missing), scrit["maxWalk"]))
    for title, part in (("全部の階", result["layouts"]), ("%d階以上" % crit["minFloor"], result["floor3plus"])):
        say("")
        say("   【%s】" % title)
        for lay in STATS_LAYOUTS:
            b = part[lay]
            r, t = b["rent"], b["total"]
            if not t.get("n"):
                say("   %s：0室" % lay)
                continue
            say("   %s：%d室　家賃 平均%s・中央値%s　管理費込み 平均%s・中央値%s"
                % (lay, t["n"], _man(r["mean"]), _man(r["median"]), _man(t["mean"]), _man(t["median"])))
            say("        管理費込みの真ん中半分：%s〜%s　広さの中央値 %s㎡　%s以下の部屋 %s%%"
                % (_man(t.get("p25")), _man(t.get("p75")), b["areaMedian"], _man(cap), b["underCap"]))
    say("")
    say("   【駅ごと：管理費込みの中央値（いちばん近い候補駅で分けた。全部の階）】")
    for stn in crit["stations"]:
        d = result["stations"].get(stn) or {}
        cells = []
        for lay in STATS_LAYOUTS:
            c = d.get(lay)
            cells.append("%s %s（%d室）" % (lay, _man(c["totalMedian"]), c["n"]) if c else "%s -" % lay)
        say("   %s：%s" % (stn, "　".join(cells)))
    if problems:
        say("")
        say("   ※ 一部うまく読めへんかった：%s" % "／".join(problems))

    payload = {
        "source": "SUUMO",
        "fetchedAt": datetime.datetime.now().strftime("%Y-%m-%dT%H:%M:%S+09:00"),
        "note": "候補駅から徒歩%d分以内の2DK・2LDK（家賃の上限・階の条件なし）。同じ部屋の重複掲載はまとめた。金額は円" % scrit["maxWalk"],
        "stations": [s for s in crit["stations"] if s not in missing],
        "cap": cap,
        "result": result,
        "problems": problems,
    }
    if IN_CLONE:
        os.makedirs(os.path.dirname(CLONE_STATS), exist_ok=True)
        with open(CLONE_STATS, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=1)
            f.write("\n")
        say("")
        say("data/raw/suumo_rent_stats.json に書き出した。")


def run(args):
    say("SUUMOで部屋をさがすで（版 %s）" % VERSION)
    self_update()
    check = "--check" in args
    want_upload = "--upload" in args
    skip_detail = "--no-detail" in args

    say("")
    say("① 条件と駅の番号を読み込み中…")
    try:
        if IN_CLONE:
            # クローンの中では手元のファイルを使う（git pull で最新にしておく）
            cond = load_json_file(os.path.join(REPO_ROOT, "data", "conditions.json"), None)
            site = load_json_file(os.path.join(REPO_ROOT, "data", "properties.json"), {})
            st = load_json_file(os.path.join(HERE, "stations.json"), None)
            if cond is None or st is None:
                raise SystemExit("data/conditions.json か tools/suumo/stations.json が読めへん")
        else:
            cond = fetch_json(RAW + "data/conditions.json")
            site = fetch_json(RAW + "data/properties.json")
            st = fetch_json(RAW + "tools/suumo/stations.json")
    except SystemExit:
        raise
    except Exception as e:
        raise SystemExit("サイトのデータが読めへんかった（%s）。ネットにつながってるか確認してな" % e)
    crit = criteria(cond)
    code_problems = resolve_codes(st)
    queries, missing = build_queries(crit, st)
    say("   候補駅：%s" % "・".join(crit["stations"]))
    say("   条件：%s／%d階以上／徒歩%d分以内／%s%s以下"
        % ("・".join(crit["layouts"]) or "間取り指定なし", crit["minFloor"], crit["maxWalk"],
           "管理費込み" if crit["withFee"] else "家賃", money(crit["maxTotal"])))
    if missing:
        say("   ※ SUUMOの番号が未登録の駅（今回は探さない）：%s" % "・".join(missing))
    if not queries:
        raise SystemExit("探せる駅がない。stations.json に駅の番号を入れてな")
    if "--stats" in args:
        run_stats(crit, st, list(code_problems))
        return

    say("")
    say("② SUUMOを検索中…（%d路線。アクセスの間隔をあけるので少し時間がかかる）" % len(queries))
    seen_rooms = {}
    stats = {"buildings": 0, "rooms": 0, "outOfArea": 0, "failed": {}, "sameInSuumo": 0, "onSite": 0}
    problems = list(code_problems)
    on_site = []
    max_pages = 1 if check else MAX_PAGES
    for q in queries:
        page = 1
        prev_sig = None
        while page <= max_pages:
            url = query_url(q, page)
            html = suumo_get(url)
            if html is None:
                say("   %s %dページ目：読めへんかった" % (q["line"], page))
                problems.append("%s %dページ目が読めへんかった" % (q["line"], page))
                break
            buildings, info = parse_list(html)
            if info["error"]:
                say("   %s：%s" % (q["line"], info["error"]))
                say("   URL: %s" % url)
                problems.append("%s：%s" % (q["line"], info["error"]))
                break
            if check:
                say("   %s：HTTP OK／%d文字／ヒット%s件／建物%d棟／部屋%d室"
                    % (q["line"], len(html), info["hit"] if info["hit"] is not None else "?",
                       len(buildings), sum(len(b["rooms"]) for b in buildings)))
                say("   中身の目印：%s" % class_inventory(html))
                for b in buildings[:2]:
                    for r in b["rooms"][:2]:
                        say("     例）%s｜%s｜%s階 %s %s㎡ %s+%s"
                            % (b["name"][:20], (b["access"] or ["?"])[0], r["floor"], r["layout"], r["area"],
                               money(r["rent"]), r["fee"]))
            if not buildings:
                if page == 1 and "cassetteitem" not in html and not check:
                    say("   %s：物件の一覧が見つからへん（ページの作りが変わったかも）" % q["line"])
                    say("   中身の目印：%s" % class_inventory(html))
                    problems.append("%s：物件の一覧が見つからへん" % q["line"])
                break
            sig = tuple(r["url"] for b in buildings for r in b["rooms"])[:10]
            if sig == prev_sig:
                break
            prev_sig = sig
            hits = 0
            for b in buildings:
                stats["buildings"] += 1
                b["near"] = near_stations(b, crit)
                for r in b["rooms"]:
                    stats["rooms"] += 1
                    if not b["near"]:
                        stats["outOfArea"] += 1
                        continue
                    why = room_fails(r, crit)
                    if why:
                        stats["failed"][why] = stats["failed"].get(why, 0) + 1
                        continue
                    k = room_key(r, b)
                    if k in seen_rooms:
                        stats["sameInSuumo"] += 1
                        old = seen_rooms[k]
                        if r["rent"] + r["fee"] < old["room"]["rent"] + old["room"]["fee"]:
                            seen_rooms[k] = {"room": r, "b": b}
                        continue
                    seen_rooms[k] = {"room": r, "b": b}
                    hits += 1
            say("   %s %dページ目：%d棟を確認、条件に合う部屋 +%d" % (q["line"], page, len(buildings), hits))
            if check:
                break
            if not info["next"] and len(buildings) < 50:
                break
            page += 1

    entries = site_entries(site)
    matched = sorted(seen_rooms.values(), key=lambda v: (v["b"]["near"][0]["walk"], v["room"]["rent"] + v["room"]["fee"]))
    new_rooms = []
    for v in matched:
        same = find_same(v["room"], v["b"], entries)
        if same:
            stats["onSite"] += 1
            continue
        new_rooms.append(v)

    say("")
    say("   SUUMOで条件に合った部屋：%d室（同じ部屋が何度も出てきた分 %d件はまとめた）" % (len(seen_rooms), stats["sameInSuumo"]))
    say("   そのうち、いまサイトに載っている部屋：%d室／まだ載っていない部屋：%d室" % (stats["onSite"], len(new_rooms)))
    if check:
        say("")
        say("確認だけで終わり。上の「建物○棟／部屋○室」が0でなければ読めてる。")
        return
    if problems and len(problems) >= len(queries):
        say("")
        say("SUUMOの検索がうまくいかへんかった：")
        for p in problems:
            say("   ・" + p)
        say("この画面をClaudeに送ってな（結果は保存もコピーもしてない）。")
        sys.exit(2)

    # 詳しいページ：まだ見ていない部屋を、サイトに載っていない部屋から先に確認する（覚えておいて次回は読まない）
    cache = load_json_file(CACHE_FILE, {})
    now = time.time()
    cache = dict((k, v) for k, v in cache.items() if now - v.get("_at", 0) < CACHE_DAYS * 86400)
    if matched and not skip_detail:
        order = new_rooms + [v for v in matched if v not in new_rooms]
        todo = [v for v in order if v["room"]["url"] and jnc_id(v["room"]["url"]) not in cache]
        say("")
        say("③ 詳しいページを確認中…（%d室。確認済みの %d室は読まない）"
            % (min(len(todo), MAX_DETAILS), len(matched) - len(todo)))
        for i, v in enumerate(todo[:MAX_DETAILS]):
            url = v["room"]["url"]
            try:
                html = suumo_get(url)
            except Blocked as e:
                say("   止まった：%s。詳しいページの確認はここまでにして、結果をまとめる" % e)
                problems.append("詳しいページの確認が途中で止まった")
                break
            label = v["b"]["name"][:18]
            if html is None:
                say("   %d/%d %s %s階 → 読めへんかった（掲載が終わったかも）"
                    % (i + 1, min(len(todo), MAX_DETAILS), label, v["room"]["floor"]))
                continue
            d = parse_detail(html)
            d["_at"] = now
            cache[jnc_id(url)] = d
            if (i + 1) % 10 == 0:
                save_json_file(CACHE_FILE, cache)
            bath = {"ok": "浴乾あり", "none": "浴乾の記載なし", None: "浴乾？"}[d.get("bathDryer")]
            say("   %d/%d %s %s階 → %s" % (i + 1, min(len(todo), MAX_DETAILS), label, v["room"]["floor"], bath))
        if len(todo) > MAX_DETAILS:
            say("   ※ 残り%d室は次回に確認する" % (len(todo) - MAX_DETAILS))
        save_json_file(CACHE_FILE, cache)

    def record(v):
        r, b = v["room"], v["b"]
        d = dict(cache.get(jnc_id(r["url"]), {}))
        d.pop("_at", None)
        return {
            "id": jnc_id(r["url"]),
            "url": r["url"],
            "name": b["name"],
            "nameGeneric": is_generic(b["name"]),
            "address": b["address"],
            "access": b["access"],
            "near": b["near"],
            "rent": r["rent"], "fee": r["fee"], "deposit": r["deposit"], "keyMoney": r["keyMoney"],
            "layout": r["layout"], "area": r["area"], "floor": r["floor"], "floors": b["floors"],
            "age": b["ageText"],
            "detail": d,
        }

    rooms = [record(v) for v in matched]
    payload = {
        "source": "SUUMO",
        "tool": "tools/suumo/suumo.py " + VERSION,
        "fetchedAt": datetime.datetime.now().strftime("%Y-%m-%dT%H:%M:%S+09:00"),
        "criteria": crit,
        "stationsSearched": [s for s in crit["stations"] if s not in missing],
        "problems": problems,
        "rooms": rooms,
    }

    say("")
    say("④ 結果")
    if problems:
        say("   ※ 一部うまく読めへんかった：%s" % "／".join(problems))
    new_ids = set(jnc_id(v["room"]["url"]) for v in new_rooms)
    shown = [c for c in rooms if c["id"] in new_ids]
    if not shown:
        say("   サイトにまだ載っていない部屋はなかった。")
    for c in shown[:40]:
        d = c["detail"]
        bath = {"ok": "浴乾あり", "none": "浴乾なし", None: "浴乾？"}[d.get("bathDryer")]
        n = c["near"][0]
        say("・%s %s階（%s %s㎡）%s 徒歩%d分 %s込み %s"
            % (c["name"][:22], c["floor"], c["layout"], c["area"], n["station"], n["walk"],
               money(c["rent"] + c["fee"]), bath))
    if len(shown) > 40:
        say("   …ほか%d室" % (len(shown) - 40))

    text = json.dumps(payload, ensure_ascii=False, indent=1) + "\n"
    say("")
    if IN_CLONE and not want_upload:
        # 今回読めなかった駅の、前回までの手入力データは残す
        old = load_json_file(CLONE_RAW, {})
        done = payload["stationsSearched"]
        payload["legacy"] = [p for p in old.get("legacy") or []
                             if not any(n.get("station") in done for n in p.get("near") or [])]
        payload["legacyExcluded"] = [x for x in old.get("legacyExcluded") or []
                                     if not any(nfkc(x.get("summary", "")).startswith(st + " ") for st in done)]
        text = json.dumps(payload, ensure_ascii=False, indent=1) + "\n"
        os.makedirs(os.path.dirname(CLONE_RAW), exist_ok=True)
        with open(CLONE_RAW + ".tmp", "w", encoding="utf-8") as f:
            f.write(text)
        os.replace(CLONE_RAW + ".tmp", CLONE_RAW)
        say("data/raw/suumo.json に書き出した（%d室）。" % len(rooms))
        if not os.environ.get("HH_QUIET_HINT"):
            say("サイトに反映するときは、リポジトリの一番上で次を1行ずつ実行してな（サーバーの自動更新ならこれも自動）。")
            say("")
            say("python3 tools/build.py")
            say("git add data")
            say('git commit -m "SUUMOの結果を反映"')
            say("git push")
        return
    with open(RESULT_FILE, "w", encoding="utf-8") as f:
        f.write(text)
    if want_upload:
        cfg = load_json_file(CONFIG_FILE, {})
        token = cfg.get("github_token")
        if not token:
            say("GitHubのトークンが未設定。貼り付けてEnterを押してな（この端末にだけ保存する）")
            token = input("トークン: ").strip()
            if token:
                cfg["github_token"] = token
                save_json_file(CONFIG_FILE, cfg)
        if token:
            ok, msg = upload(payload, token)
            if ok:
                say("GitHubに送った。次の自動更新でサイトに反映される。")
                return
            say(msg)
    say("結果は %s に保存した（%d室）。" % (os.path.basename(RESULT_FILE), len(rooms)))
    say("サイトに入れるには、次のコマンドでGitHubに送ってな。")
    say("")
    say("python3 suumo.py --upload")


def main():
    args = sys.argv[1:]
    if "-h" in args or "--help" in args:
        say(__doc__)
        return
    try:
        run(args)
    except Blocked as e:
        say("")
        say("止まった：%s。（data/raw/suumo.json は書き換えてない）" % e)
        say("しばらく（数時間）あけてから、もう一度動かしてな。何度も続くようなら教えて。")
        sys.exit(2)
    except KeyboardInterrupt:
        say("\n途中で止めた。")
        sys.exit(130)


if __name__ == "__main__":
    main()
