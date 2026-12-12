#!/usr/bin/env bash
# 秘書（Morrow profile）の直近の会話で、道具に web_extract が無く web_search があることを確かめる（#1575）。
# Hermesが会話ごとに保存する道具の一覧（state.db）を読むだけで、何も書き換えない。subpcで流す。
#
#   設定を変えて morrow-hermes を再起動 → チャットで何か1通送る → hermes-bridge/check-web-tools.sh
#
# 終了コード: 0=期待どおり / 1=web_extract がある・web_search が無い / 2=判定できない
# 別のprofileを見るとき: HERMES_PROFILE=morrow-evalstub SESSION_SOURCE=morrow-eval hermes-bridge/check-web-tools.sh
set -euo pipefail

exec python3 -I - "${HERMES_HOME_DIR:-$HOME/.hermes}/profiles/${HERMES_PROFILE:-morrow}" "${SESSION_SOURCE:-morrow}" <<'PY'
import datetime
import json
import os
import sqlite3
import sys

profile, source = sys.argv[1], sys.argv[2]


def unknown(message):
    print(f"check-web-tools: 判定できない: {message}", file=sys.stderr)
    sys.exit(2)


try:
    changed_at = os.path.getmtime(os.path.join(profile, "config.yaml"))
    db = sqlite3.connect(f"file:{os.path.join(profile, 'state.db')}?mode=ro", uri=True)
    row = db.execute(
        "select s.started_at, coalesce(s.last_activity_at, s.started_at), coalesce(p.prompt, s.tool_names) "
        "from sessions s left join system_prompts p on p.hash = s.tool_names "
        "where s.source = ? and s.tool_names is not null order by 2 desc limit 1",
        (source,),
    ).fetchone()
except (OSError, sqlite3.Error) as error:
    unknown(str(error))

if row is None:
    unknown(f"source={source} の会話がありません")
if row[1] < changed_at:
    unknown("config.yaml を変えた後の発言がありません。チャットで1通送ってから流してください")

try:
    saved = json.loads(row[2])
    tools = saved["tools"] if isinstance(saved, dict) else saved
    names = {tool if isinstance(tool, str) else tool["function"]["name"] for tool in tools}
except (ValueError, KeyError, TypeError):
    unknown("保存された道具の一覧を読めません（Hermesの版で形が変わった可能性）")

when = datetime.datetime.fromtimestamp(row[1]).strftime("%Y-%m-%d %H:%M")
print(f"直近の会話（最後の発言 {when}）の道具: web_extract={'あり' if 'web_extract' in names else 'なし'} / web_search={'あり' if 'web_search' in names else 'なし'}")
sys.exit(1 if "web_extract" in names or "web_search" not in names else 0)
PY
