#!/usr/bin/env bash
# ウェブを読む作業役のHermes profile（morrow-worker）と、その `hermes serve` のユーザーunitを作る・作り直す（#1574）。
#
#   hermes-bridge/worker/setup-worker.sh                       # profileとunitだけ
#   WRITE_BRIDGE_ENV=1 hermes-bridge/worker/setup-worker.sh    # ブリッジへ接続先も書き足す
#
# - **道具を1つも持たせない**（`platform_toolsets.cli: []`・MCP無し・記憶無し・プラグイン無し）
# - モデルの設定だけを秘書の `morrow` profileから写す。**`morrow` には書き込まない**
# - 待ち受けは 127.0.0.1:19122。トークンは新しく作り、~/.config/morrow-hermes/worker.env に置く（表示しない）
# - WRITE_BRIDGE_ENV=1 のときだけ、bridge.env へ HERMES_WORKER_URL・HERMES_WORKER_SESSION_TOKEN を書き足す
set -euo pipefail

PROFILE="morrow-worker"
PORT="${MORROW_WORKER_PORT:-19122}"
HERMES_HOME_DIR="${HERMES_HOME_DIR:-$HOME/.hermes}"
CONFIG_DIR="$HOME/.config/morrow-hermes"
UNIT="morrow-worker-hermes.service"
HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$HERMES_HOME_DIR/profiles/morrow/config.yaml"
DST="$HERMES_HOME_DIR/profiles/$PROFILE"

[ -f "$SRC" ] || { echo "setup-worker: $SRC が無い" >&2; exit 2; }
[ -d "$DST" ] || hermes profile create "$PROFILE" --no-alias --no-skills

# 設定は丸ごと書き直す（写すのは model の節だけ）
python3 - "$SRC" "$DST/config.yaml" <<'PY'
import sys
import yaml

source = yaml.safe_load(open(sys.argv[1], encoding="utf-8"))
config = {
    "_config_version": source.get("_config_version"),
    "model": source["model"],
    "platform_toolsets": {"cli": []},
    "mcp_servers": {},
    "plugins": {"enabled": []},
    "memory": {"memory_enabled": False, "user_profile_enabled": False},
    "agent": {"max_turns": 1},
    "curator": {"enabled": False},
}
with open(sys.argv[2], "w", encoding="utf-8") as out:
    yaml.safe_dump(config, out, allow_unicode=True, sort_keys=False)
PY
chmod 600 "$DST/config.yaml"
cp "$HERE/SOUL.md" "$DST/SOUL.md"

umask 077
mkdir -p "$CONFIG_DIR"
if [ ! -f "$CONFIG_DIR/worker.env" ]; then
  printf 'HERMES_DASHBOARD_SESSION_TOKEN=%s\n' "$(openssl rand -hex 32)" > "$CONFIG_DIR/worker.env"
fi

mkdir -p "$HOME/.config/systemd/user"
cat > "$HOME/.config/systemd/user/$UNIT" <<UNITFILE
[Unit]
Description=Hermes (web worker profile, no tools)
After=network-online.target

[Service]
EnvironmentFile=%h/.config/morrow-hermes/worker.env
ExecStart=%h/.local/bin/hermes -p $PROFILE serve --isolated --host 127.0.0.1 --port $PORT
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
UNITFILE

# ブリッジへ接続先を渡す（反映はブリッジの再起動＝scripts/update-hermes-bridge.sh）
BRIDGE_ENV="$CONFIG_DIR/bridge.env"
if [ "${WRITE_BRIDGE_ENV:-0}" = "1" ] && [ -f "$BRIDGE_ENV" ] && ! grep -q '^HERMES_WORKER_URL=' "$BRIDGE_ENV"; then
  token="$(sed -n 's/^HERMES_DASHBOARD_SESSION_TOKEN=//p' "$CONFIG_DIR/worker.env")"
  printf 'HERMES_WORKER_URL=http://127.0.0.1:%s\nHERMES_WORKER_SESSION_TOKEN=%s\n' "$PORT" "$token" >> "$BRIDGE_ENV"
fi

systemctl --user daemon-reload
systemctl --user enable --quiet "$UNIT"
systemctl --user restart "$UNIT"
echo "setup-worker: $PROFILE を用意した（127.0.0.1:$PORT）"
