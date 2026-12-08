#!/usr/bin/env bash
# 毎日の自動更新：SUUMO から集める → サイトのデータを作る → 変わっていれば GitHub に push
#（HOME'S はアクセスを断られるので動かさない。data/raw/homes.json は前回のまま使われる）
#
#   bash tools/run.sh
#
# ・集めるのに失敗した方は前回のデータのまま（空の結果でサイトを上書きしない）
# ・ログは標準出力に出す（systemd で動かすと journalctl --user -u house-hunting で見られる）

set -u
cd "$(dirname "$0")/.." || exit 1
export TZ=Asia/Tokyo
export PYTHONIOENCODING=utf-8
export PYTHONUNBUFFERED=1
export HH_QUIET_HINT=1

# ホストの python3 を使う
PY=python3

log() {
  echo "[$(date '+%F %T')] $*"
}

# GitHub の最新を取り込む。まだ送れていない自動更新がぶつかったら、それは捨てて合わせる（次で作り直すので）
sync_repo() {
  for attempt in 1 2 3; do
    if git pull --rebase --autostash -q; then
      return 0
    fi
    if [ -d .git/rebase-merge ] || [ -d .git/rebase-apply ]; then
      git rebase --abort
      if [ -z "$(git log '@{u}..HEAD' --format=%s | grep -v '^物件データを自動更新')" ]; then
        log "GitHub 側の変更とぶつかったので、まだ送れていない自動更新は捨てて合わせる"
        git reset -q --keep '@{u}' && return 0
      fi
      log "GitHub 側の変更とぶつかった。git status で確かめて手で直してな"
      return 1
    fi
    log "git pull に失敗（${attempt}回目）。1分待ってやり直す"
    sleep 60
  done
  return 1
}

if [ -z "$(git config user.email)" ]; then
  export GIT_AUTHOR_NAME="house-hunting bot" GIT_AUTHOR_EMAIL="house-hunting@localhost"
  export GIT_COMMITTER_NAME="house-hunting bot" GIT_COMMITTER_EMAIL="house-hunting@localhost"
fi

log "開始"
if ! sync_repo; then
  log "GitHub の最新を取り込めへんかったので中止"
  exit 1
fi

if "$PY" tools/suumo/suumo.py; then
  log "SUUMO：完了"
else
  log "SUUMO：失敗（前回のデータのまま）"
fi

# 地図データ（OpenStreetMap）のスーパー：6日以上たっていれば取り直す（週1回、1リクエスト）
if ! "$PY" tools/osm_supermarkets.py; then
  log "地図データのスーパー：取れへんかった（前回のまま）"
fi

if ! "$PY" tools/build.py; then
  log "サイトのデータづくりに失敗したので、今回の変更は捨てて中止"
  git checkout -- data
  exit 1
fi

if [ -z "$(git status --porcelain -- data)" ]; then
  log "変更なし"
  exit 0
fi

git add data
if ! git commit -q -m "物件データを自動更新（$(date '+%-m月%-d日')）"; then
  log "コミットに失敗"
  exit 1
fi

for attempt in 1 2 3; do
  if git push -q; then
    log "push した。数分でサイトに反映される"
    exit 0
  fi
  log "push に失敗（${attempt}回目）。取り込み直してやり直す"
  sleep 20
  sync_repo || break
done

log "push できへんかった（次の回にまとめて送る）"
exit 1
