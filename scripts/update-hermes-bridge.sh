#!/usr/bin/env bash
#
# subpcのHermesブリッジ（morrow-hermes-bridge）を origin/main の版へ更新して再起動する（#1145）。
#
# **ブリッジはMorrowのデプロイ（deploy.yml）では配られない。** subpcの専用チェックアウト
# （既定 ~/apps/morrow-hermes-bridge。systemdのユーザーunitの WorkingDirectory）を手で進める必要があり、
# 忘れるとMorrowだけが新しいAPIを呼んで、古いブリッジが404 `not_found` を返す
# （#1145。11/8の版のまま止まっていて、履歴API〔#752〕が無く「前回の会話を読み込めませんでした」になっていた）。
# `hermes-bridge/` を変えたPRがmainへ入ったら、subpcでこれを流す。
#
# 使い方（subpcで）:
#
#   scripts/update-hermes-bridge.sh            # origin/main へ
#   scripts/update-hermes-bridge.sh <コミット>  # 版を指定（戻すとき）
#
# 引数なしの回は、秘書の指示文（hermes-bridge/profile/SOUL.md）もprofileへ反映する（#1780。手で写す手順は忘れられる）。
# 元の指示文は日時つきの控え（SOUL.md.bak-…）に残す。版を指定した回は指示文を変えない（戻すときに指示文まで古くしない）。
#
# 再起動の数秒の間、進行中のターンは切れる（ブリッジは切断で中断する）。ブリッジには進行中のターンを数えるAPIが無いので、
# ブリッジのポートに張られたままの接続（ターンはSSEで張りっぱなし）があれば止まる。承知で流すときは FORCE=1。
set -euo pipefail

BRIDGE_DIR="${MORROW_HERMES_BRIDGE_DIR:-$HOME/apps/morrow-hermes-bridge}"
ENV_FILE="${MORROW_HERMES_BRIDGE_ENV:-$HOME/.config/morrow-hermes/bridge.env}"
UNIT="morrow-hermes-bridge"
TARGET="${1:-origin/main}"
SYNC_SOUL=$([ $# -eq 0 ] && echo 1 || echo 0)

cd "$BRIDGE_DIR"
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "エラー: $BRIDGE_DIR に未コミットの変更があります。片付けてから流してください。" >&2
  exit 1
fi

before=$(git rev-parse --short HEAD)
git fetch --quiet origin main
target_sha=$(git rev-parse --verify --quiet "${TARGET}^{commit}") || {
  echo "エラー: $TARGET が見つかりません。" >&2
  exit 1
}
git checkout --quiet --detach "$target_sha"
after=$(git rev-parse --short HEAD)
echo "ブリッジ: $before -> $after"
git log --oneline "$before..$after" -- hermes-bridge src/lib/hermes/contract.ts || true

set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

open_conns=$(ss -Htn state established "( sport = :${MORROW_HERMES_BRIDGE_PORT} )" | wc -l)
if [ "$open_conns" -gt 0 ] && [ "${FORCE:-0}" != "1" ]; then
  echo "エラー: ブリッジへの接続が ${open_conns} 本あります（進行中のターンの可能性）。終わってから流すか、FORCE=1 を付けてください。" >&2
  echo "（版は $after へ切り替え済みで、再起動だけしていません）" >&2
  exit 1
fi

systemctl --user restart "$UNIT"

# /health は認証の内側。トークンと許可済みの送信元（tailscale serveが付ける X-Forwarded-For）を真似て叩く
client_ip="${MORROW_HERMES_BRIDGE_ALLOWED_IPS%%,*}"
for _ in $(seq 1 15); do
  if body=$(curl -fsS --max-time 10 \
    -H "Authorization: Bearer ${MORROW_HERMES_BRIDGE_TOKEN}" \
    -H "X-Forwarded-For: ${client_ip}" \
    "http://127.0.0.1:${MORROW_HERMES_BRIDGE_PORT}/health" 2>/dev/null); then
    echo "health: $body"
    healthy=1
    break
  fi
  sleep 1
done
if [ "${healthy:-0}" != "1" ]; then
  echo "エラー: 再起動後に /health が応答しません（journalctl --user -u $UNIT を見てください）。" >&2
  exit 1
fi

# 指示文の反映。cp -p は使わない（更新時刻が新しくなることで、Morrowが会話を区切り直す。#1758）
soul_src="hermes-bridge/profile/SOUL.md"
soul_dst="${MORROW_HERMES_HOME:-$HOME/.hermes/profiles/morrow}/SOUL.md"
if cmp -s "$soul_src" "$soul_dst"; then
  echo "指示文: 変更なし"
elif [ "$SYNC_SOUL" != "1" ]; then
  echo "指示文: $soul_dst は $after の版と違います（版を指定したので変えていません）"
else
  if [ -f "$soul_dst" ]; then
    backup="${soul_dst}.bak-$(date +%Y%m%d-%H%M%S)-$$"
    cp "$soul_dst" "$backup"
    echo "指示文: 元の版を $backup に控えました"
  fi
  cp "$soul_src" "$soul_dst"
  echo "指示文: $soul_dst へ反映しました"
fi
