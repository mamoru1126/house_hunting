# SUUMOの部屋を探すプログラム

ふだんはサーバーの毎朝の自動更新（`tools/run.sh`）がこれを動かす。しくみとサーバーの準備は [`tools/README.md`](../README.md)。

## PC・サーバーで動かす（リポジトリのクローンの中）

Python 3 があれば、追加で入れるものはない。リポジトリの一番上で動かす。

```
python3 tools/suumo/suumo.py --check
python3 tools/suumo/suumo.py
```

- `--check` はSUUMOが読めるかの確認だけ（各路線1ページ）。「建物○棟／部屋○室」が0でなければOK
- 本番は条件に合う部屋をすべて `data/raw/suumo.json` に書き出す。詳しいページ（浴室乾燥機・コンロ・各部屋の広さなど）は1回300室まで読み、30日覚えておく
- サイトに反映するのは `python3 tools/build.py` で、そのあと `data` をコミットして push する（自動更新ならここまで自動）
- 証明書のエラーが出たら `pip install certifi` を1回実行する

## iPhoneで動かす（予備。a-Shell）

サーバーのSUUMOがアクセスを止められたときなどに使う。

はじめに1回だけ、a-Shellで次を1行ずつ実行する。

```
pip install certifi
curl -L -o suumo.py https://raw.githubusercontent.com/mamoru1126/house_hunting/master/tools/suumo/suumo.py
```

使うときは次を実行する。結果を GitHub の `data/raw/suumo.json` に送り、次の自動更新でサイトに入る。

```
python3 suumo.py --upload
```

- 初回だけGitHubのトークンを聞かれる。このリポジトリの「Contents」を読み書きできるトークン（条件ページの保存に使うものと同じ種類）を貼る。トークンはこのiPhoneの `suumo_config.json` にだけ保存される
- プログラムは動かすたびに最新版に入れ替わる

## 探す条件

- 候補駅・間取り・階・徒歩・家賃は `data/conditions.json`（サイトの条件ページ）をそのまま使う。徒歩・階・家賃は「あと少し（△）」の範囲まで探す
- 2SLDK は 2LDK、3SLDK は 3LDK として扱う
- 駅の番号は `tools/suumo/stations.json`。条件ページで駅を足したら、SUUMOでその駅を選んだ検索結果のURLを Claude に送ると番号を足す
- JR環状線・JR東西線・長堀鶴見緑地線・四つ橋線の番号はまだ入っていない（京橋・森ノ宮・本町はほかの路線で探している）

## 同じ部屋の扱い

- SUUMOで同じ部屋を複数の不動産屋が載せている場合は、プログラムの段階で1件にまとめる（間取りの表記ゆれは見ない）
- HOME'S にも同じ部屋があれば、`tools/build.py` で HOME'S の掲載を使う（足りない情報は SUUMO から補う）
- 同じ部屋かどうかは「住所の丁目（または建物名）・階・広さ」と、建物名がないときは家賃と築年数も見て判定する
