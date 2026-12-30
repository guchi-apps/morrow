#!/usr/bin/env bash
# app-deploy-gate がマイグレーションの直前に、置き場をカレントディレクトリにして実行する。
# gate は .env をキーごとに上書きするだけで行を消さないので、配布をやめた変数はここで消す。
# 本番で消えたことを確認したら、このファイルは削除してよい。
set -euo pipefail

if [ -f .env ]; then
  sed -i '/^ALLOWED_GOOGLE_EMAILS=/d' .env
  # 値は出さず、残った行数だけをデプロイのログに残す。
  echo "pre-migrate: .env の ALLOWED_GOOGLE_EMAILS の行数: $(grep -c '^ALLOWED_GOOGLE_EMAILS=' .env || true)"
fi
