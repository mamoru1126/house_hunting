# SUUMOの部屋を探すプログラム

SUUMOはこちら（Claude）の環境から検索ページを開けないので、手元のPCかiPhoneでプログラムを動かして探す。
結果をClaudeに渡すと、サイトに追加される。

## PCで動かす（リポジトリをクローンして）

Python 3 があれば、追加で入れるものはない。リポジトリの一番上で、次のコマンドを1行ずつ実行する。

```
git clone https://github.com/mamoru1126/house_hunting.git
```

```
cd house_hunting
```

```
python3 tools/suumo/suumo.py --check
```

```
python3 tools/suumo/suumo.py
```

- `--check` はSUUMOが読めるかの確認だけ（1ページずつ）。「建物○棟／部屋○室」が0でなければOK
- 本番は5〜10分かかることがある（SUUMOにやさしく、アクセスの間隔をあけている）
- 結果は `data/suumo_candidates.json` に書き出され、クリップボードにもコピーされる（Mac・Windows・Linuxのxclip等）
- サイトに入れるには、チャットに貼り付けて送るか、次のコマンドで送ってからチャットで「SUUMO取り込んで」と言う（毎朝の自動更新でも入る）

```
git add data/suumo_candidates.json
```

```
git commit -m "SUUMOの候補を更新"
```

```
git push
```

- クローンから動かすときは自動更新しない。新しくするときは `git pull`
- 証明書のエラーが出たら `pip install certifi` を1回実行する

## iPhoneで動かす（a-Shell）

### はじめの準備（1回だけ）

1. App Storeで「a-Shell」（無料）を入れる
2. a-Shellを開いて、次の2つのコマンドを1行ずつ実行する

```
pip install certifi
```

```
curl -L -o suumo.py https://raw.githubusercontent.com/mamoru1126/house_hunting/master/tools/suumo/suumo.py
```

### 使い方

a-Shellで次のコマンドを実行する。

```
python3 suumo.py
```

- 2〜5分かかる。終わるまでa-Shellを開いたままにしておく
- 終わると結果が自動でコピーされる。Claudeのチャットに貼り付けて送ると、サイトに追加される
- プログラムは動かすたびに最新版に自動で入れ替わる（入れ直しは不要）

うまく動かないときは、次のコマンドの画面をスクショしてClaudeに送る。

```
python3 suumo.py --check
```

## 探す条件

- 候補駅・間取り・階・徒歩・家賃は、サイトの条件ページ（`data/conditions.json`）をそのまま使う
  - 徒歩・階・家賃は「あと少し（△）」の範囲まで含めて探す
- 駅の番号は `tools/suumo/stations.json`。条件ページで駅を足したら、SUUMOでその駅を選んだ検索結果のURLをClaudeに送ると番号を足す

## 重複の扱い

- サイトに載っている部屋（HOME'S・SUUMO・浴室乾燥機の記載がなく外した物件）と同じ部屋は、プログラムの段階で外す
  - 同じ部屋かどうかは「住所の丁目（または建物名）・階・広さ」で判定
- SUUMOで同じ部屋を複数の不動産屋が載せている場合は1件にまとめる（安い方）
- 取り込むときにもう一度確かめる（`tools/suumo/merge.py`）。HOME'Sにも同じ部屋があればHOME'Sの掲載を使う
- サイトの一覧でも、同じ部屋が2件あればHOME'Sの方だけ表示する

## 自動で取り込みたいとき（任意）

```
python3 suumo.py --upload
```

- 結果をGitHubの `data/suumo_candidates.json` に送る。毎朝9時17分の自動更新でサイトに入る
- 初回だけGitHubのトークンを聞かれる。このリポジトリの「Contents」を読み書きできるトークン（条件ページの保存に使うものと同じ種類）を貼る。トークンはこのiPhoneの `suumo_config.json` にだけ保存される
- ショートカットアプリのオートメーションで、毎朝a-Shellの「Execute Command」に `python3 suumo.py --upload` を入れておくと全自動にできる（この部分は未確認）

## 取り込み（Claude側）

```
python3 tools/suumo/merge.py
```

- 引数なしで `data/suumo_candidates.json`、ファイルを渡すとチャットに貼られた結果を取り込む
- 浴室乾燥機あり → 一覧（properties）、記載なし → 外した物件（excluded）、詳しいページ未確認 → 保留
- `--dry-run` で書き込まずに確認、`--skip jnc_…` で指定の部屋を除外
- 「座標が必要」と出たら、国土地理院の住所検索で丁目の座標を取り `data/places.json` に足す
