#!/usr/bin/env bash
# 毎朝 tools/run.sh を動かす systemd のタイマーを入れる（ユーザー単位。sudo は最後の1回だけ）
#
#   bash tools/systemd/install.sh            … 毎朝 6:40（日本時間）ごろに動かす
#   bash tools/systemd/install.sh 05:30      … 時刻を変える
#
# 入れたあとに使うコマンド
#   systemctl --user list-timers house-hunting.timer   … 次に動く時刻
#   systemctl --user start house-hunting.service       … 今すぐ1回動かす
#   journalctl --user -u house-hunting -n 100          … ログを見る
#   systemctl --user disable --now house-hunting.timer … 止める

set -eu
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
TIME="${1:-06:40}"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
mkdir -p "$UNIT_DIR"

cat > "$UNIT_DIR/house-hunting.service" <<EOF
[Unit]
Description=部屋さがしサイトの物件データ更新（HOME'S・SUUMO → GitHub Pages）

[Service]
Type=oneshot
WorkingDirectory=$REPO
ExecStart=/usr/bin/env bash "$REPO/tools/run.sh"
TimeoutStartSec=3h
Nice=10
EOF

cat > "$UNIT_DIR/house-hunting.timer" <<EOF
[Unit]
Description=部屋さがしサイトの物件データ更新（毎日 $TIME ごろ）

[Timer]
OnCalendar=*-*-* $TIME:00 Asia/Tokyo
RandomizedDelaySec=10min
Persistent=true

[Install]
WantedBy=timers.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now house-hunting.timer
systemctl --user list-timers house-hunting.timer --no-pager || true

if [ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null || echo no)" != "yes" ]; then
  echo
  echo "ログインしていない間も動くように、次のコマンドを1回だけ実行してな（パスワードを聞かれる）："
  echo
  echo "sudo loginctl enable-linger $USER"
fi
