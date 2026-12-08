# 物件データの自動更新

常時動いている Ubuntu サーバーで毎朝、SUUMO を探し直して、サイトのデータを GitHub に push する（HOME'S はアクセスを断られるので、毎朝の自動更新では動かさない。`data/raw/homes.json` は前回のまま使う）。

## しくみ

| 順番 | プログラム | やること | 書き出すファイル |
| --- | --- | --- | --- |
| 1 | `tools/homes.py` | HOME'S を候補駅ごとに検索し、条件に合う部屋の部屋ページを読む | `data/raw/homes.json` |
| 2 | `tools/suumo/suumo.py` | SUUMO を路線ごとに検索し、条件に合う部屋の詳しいページを読む | `data/raw/suumo.json` |
| 3 | `tools/build.py` | 2つをまとめて、同じ部屋は1件にする（HOME'S を優先）。浴室乾燥機の記載で一覧・外した物件・確認待ちに分け、座標を足す | `data/properties.json`・`data/places.json`・`data/status.json` |
| ― | `tools/osm_supermarkets.py` | 地図データ（OpenStreetMap）から候補駅のあたりのスーパーをまとめて取る（週1回、1リクエスト）。`build.py` が物件ごとに一番近いチェーンのスーパーを足す | `data/raw/osm_supermarkets_area.json` |
| 4 | `tools/run.sh` | 2・3を順に動かし（1 は手で動かすときだけ）、変わっていればコミットして push | — |

- 探す条件は `data/conditions.json`（サイトの条件ページ）。徒歩・階・家賃は「あと少し（△）」の範囲まで探す
- 片方のサイトで失敗（アクセスを止められた・読めなかった）しても、その分は前回のデータのまま。空の結果でサイトを上書きしない
- 部屋ページは30日覚えておく（`tools/homes_cache.json`・`tools/suumo/suumo_cache.json`、コミットしない）。初回は30分〜1時間ほど、2回目からは新しい部屋の分だけ読む
- 何がうまくいかなかったかは `data/status.json` の `problems` に残る
- 候補駅を足したときは、HOME'S の駅ページ（`tools/homes_stations.json`）と SUUMO の駅の番号（`tools/suumo/stations.json`）も足す。足していない駅は探さずに `problems` に出る

## サーバーの準備（1回だけ）

### 1. このリポジトリだけに書き込める鍵（デプロイキー）を作る

```
ssh-keygen -t ed25519 -N "" -C "house_hunting server" -f ~/.ssh/house_hunting_deploy
cat ~/.ssh/house_hunting_deploy.pub
```

表示された1行を、GitHub の house_hunting → Settings → Deploy keys → Add deploy key に貼り、「Allow write access」にチェックを入れて保存する。

### 2. SSH にその鍵を使わせる

```
cat >> ~/.ssh/config <<'EOF'
Host github-house
  HostName github.com
  User git
  IdentityFile ~/.ssh/house_hunting_deploy
  IdentitiesOnly yes
EOF
```

```
ssh -T github-house
```

初回は `yes` と打つ。「successfully authenticated」と出ればOK。

### 3. リポジトリを用意する

まだクローンしていないとき：

```
git clone github-house:mamoru1126/house_hunting.git ~/house_hunting
```

すでにクローンしてあるとき（そのフォルダで）：

```
git remote set-url origin github-house:mamoru1126/house_hunting.git
git pull
```

### 4. 動くか確かめる

```
cd ~/house_hunting
python3 tools/homes.py --check
python3 tools/suumo/suumo.py --check
bash tools/run.sh
```

- `--check` は各駅（各路線）の1ページ目だけ読んで、読めたかを表示する。HOME'S で「読めた行0」や「建物が分からん行」が多いときは、その画面を Claude に送る
- `bash tools/run.sh` が本番と同じ。最後に「push した」と出れば、数分でサイトに反映される

### 5. HOME'S 用にブラウザを入れる

HOME'S は「ロボットでないかの確認ページ」を出すので、普通のプログラムでは読めない。Playwright（ブラウザを動かす部品）と Chromium を入れると、`homes.py` がブラウザでページを開き、確認ページはブラウザ自身がこなす。リポジトリの一番上で：

```
pip install --user playwright
python3 -m playwright install --with-deps chromium
python3 tools/homes.py --check
```

- 1行目は Playwright をホストの python3 に入れる（`externally-managed-environment` と出たら `--break-system-packages` を付ける）
- 2行目は Chromium と必要な部品を入れる（途中でパスワードを聞かれる）
- `run.sh` もホストの `python3` で動く（`.venv` は使わない）。ただし今は HOME'S にアクセスを断られる（HTTP 403）ので、`run.sh` は HOME'S を動かさない
- 正体は隠さない（偽装・CAPTCHA を解くことはしない）。CAPTCHA（人の確認）が出たり、確認ページから進めなかったりしたら止めて、HOME'S は前回のデータのまま。止められたページは `tools/homes_debug.html` に残る
- HOME'S の利用規約は自動取得を禁止している可能性が高い。使うかどうかは自分の判断で。アクセスはゆっくり（1ページ3秒ほどあける）、画像は読まない

### 6. 毎朝動かす

```
bash tools/systemd/install.sh
sudo loginctl enable-linger $USER
```

- 毎朝6時40分（日本時間）ごろに動く。時刻を変えるときは `bash tools/systemd/install.sh 05:30` のように渡す
- 2行目は、ログインしていない間も動かすための設定（1回だけ）
- サーバーが止まっていた日は、次に起動したときに動く

## ふだん使うコマンド

```
systemctl --user list-timers house-hunting.timer
systemctl --user start house-hunting.service
journalctl --user -u house-hunting -n 100
systemctl --user disable --now house-hunting.timer
```

上から、次に動く時刻・今すぐ1回動かす・ログを見る・止める。

## メモ

- コミットの名前は、サーバーの git に名前を設定していなければ「house-hunting bot」になる
- push の前に GitHub の最新を取り込む。まだ送れていない自動更新が手での修正とぶつかったときは、自動更新の方を捨てて GitHub に合わせる（次の回に作り直す）
- 手元のPCやサーバーで1つずつ動かすこともできる（`python3 tools/homes.py` → `python3 tools/suumo/suumo.py` → `python3 tools/build.py`）。`build.py --offline` は座標とスーパーをネットで調べない
- 家賃の相場のページ（stats.html）：SUUMO は `python3 tools/suumo/suumo.py --stats` で data/raw/suumo_rent_stats.json を作る。HOME'S はサーバーから一覧を開けないので、Claude が一覧から部屋を書き出した data/raw/homes_rent_rows.csv を `python3 tools/homes_rent_stats.py` でまとめて data/raw/homes_rent_stats.json を作る（同じ部屋＝同じ町・階・広さ・家賃は1室にまとめる。駅はいちばん近い候補駅）
