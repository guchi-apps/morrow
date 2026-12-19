# morrow-hermes-bridge（#737）

subpcの127.0.0.1で動く、Hermes Agentへの中継。設計は `docs/hermes-route.md`、操作の範囲は `docs/hermes-actions.md`。
`tailscale serve` の裏に置き、Hermesの `/api/ws` のうち**ターンの開始・承認の回答・中断だけ**を通す。履歴（#752）はHermesのREST（`GET /api/sessions/{id}`・`/messages`。認証はヘッダー `X-Hermes-Session-Token` に同じトークン）を読むだけで、`source` が `morrow` のセッションに限る。Hermesの行には `api_content`・暗号化された推論・道具の引数と結果が載る（実物で確認）ので、`history.ts` が許可リストで絞る。依存は足していない（Node標準の `http`・`WebSocket`）。

```bash
pnpm hermes-bridge   # node hermes-bridge/server.ts
```

| 環境変数 | 内容 |
|---|---|
| `MORROW_HERMES_BRIDGE_PORT` | 待受ポート（127.0.0.1にだけバインド） |
| `HERMES_URL` | Hermesの宛先（例 `http://127.0.0.1:<ポート>`）。WebSocket（`/api/ws`）とREST（履歴の `/api/sessions`）の両方に使う |
| `HERMES_DASHBOARD_SESSION_TOKEN` | Hermesのトークン（subpcの外へ出さない） |
| `MORROW_HERMES_BRIDGE_TOKEN` | Morrowが送るBearer。**未設定なら全部401** |
| `MORROW_HERMES_PROPOSE_MCP_PORT` | 任意。提案用の何もしないMCP（`morrow_propose_action`）の待受ポート（127.0.0.1の `/mcp`。外へ出さない）。Morrow専用profileの `mcp_servers` の接続先にする |
| `MORROW_HERMES_HOME` | 任意。Morrow専用profileのディレクトリ（例 `~/.hermes/profiles/morrow`）。**スキル・記憶の確認・承認（#1154・#1155）に必要**。未設定ならスキル・記憶の口は503 `feature_disabled`（Morrowの `/skills`・`/memory` には「ブリッジでスキル・記憶の機能が設定されていません」と出る。#1225） |
| `MORROW_HERMES_BRIDGE_ALLOWED_IPS` | 許可する送信元（`X-Forwarded-For`）をカンマ区切りで。**空なら全部403** |

API: `GET /health`（#1158から、Hermesの `mcp.servers.status` を読んでAIDEの道具の読み込み状態 `aide` も返す）・`POST /turns`（SSE）・`POST /turns/<id>/approval`（`once`・`deny` だけ）・`POST /turns/<id>/interrupt`・`GET /sessions/<id>/messages?limit=N`（#752。直近N件・既定50・上限100）・`PUT /sessions/<id>/title`（#1347。会話全体の要約を題名にする。Hermes RESTのPATCH）。

ウェブを読む口（#1574。`docs/hermes-worker.md`）: `POST /web-tasks`（`{sourceId}` か `{url, instruction}`。終わるまで待つ。同時に1本）・`GET /web-tasks/<作業役のセッションid>`。
`HERMES_WORKER_URL`・`HERMES_WORKER_SESSION_TOKEN`（作業役の `hermes serve`）が無ければ503 `feature_disabled`。Chromeのコマンド名は `MORROW_WEB_CHROME`（既定 `google-chrome-stable`）。
記憶（#1155）: `GET /memory/pending`（保留。`<HERMES_HOME>/pending/memory/*.json` を読み、7日超は消す）・`POST /memory/pending/<id>/approve|discard`（`command.dispatch` の `memory approve|reject <id>`。`arg` は `pending`・`approve`・`reject`＋8桁hexだけ）・`GET /memory/entries`（`memories/{USER,MEMORY}.md` を `\n§\n` で分けて返す）・`DELETE /memory/entries`（`{ target, text }`。全文が一致した1項目だけをファイルから外す）。

スキル（#1154）: `GET /skills/pending`（保留。`<HERMES_HOME>/pending/skills/*.json` を読み、7日超は消す。`?diff=0` は差分なし、`?diff=<id>` はその1件だけ差分を取る。#1368）・`POST /skills/pending/<id>/approve|discard`（Hermesの `command.dispatch` の `skills approve|reject <id>` へ。`arg` は `pending`・`diff`・`approve`・`reject`＋8桁hexだけ通す）・`GET /skills/installed`・`GET /skills/installed/<name>`（SKILL.md の本文。10万字で切り、`skills/` の外を指すリンクは読まない。#1742）・`DELETE /skills/installed/<name>`（同梱スキルは409）。
1セッション1ターン（409）・全体2本（429）・1ターン10分・15秒ハートビート・切断で中断。

**Morrowのデプロイでは配られない。** subpcでは `~/apps/morrow-hermes-bridge` のチェックアウトから動くので、このディレクトリを変えたらmainへ入った後に `scripts/update-hermes-bridge.sh` で更新・再起動する（#1145。`docs/hermes-route.md`）。

評価セット（実Hermesで道具の呼び出しを確かめる）は `hermes-bridge/eval/`（`docs/hermes-route.md`「評価セット」）。

`profile/SOUL.md` はMorrow専用profileの `SOUL.md` の正本（#1148。ブリッジのコードからは読まない。反映は `docs/hermes-route.md`）。

テストは `test/hermes-bridge.test.ts`（Hermesの代わりに偽の接続を差し込む）。**実物のHermesでの疎通は #738 の手作業**で確かめる。
`session.create` / `session.resume` の応答の項目名（`session_id`・`stored_session_id`）は実測前の想定で、疎通で違えば `turn.ts` の `openSession()` を直す。
