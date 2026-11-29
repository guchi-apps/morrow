# LLMの提供元とモデル（#1302）

LLMの呼び出しは提供元に依らない層（`src/lib/llm/`）を通る。呼び出し側はモデルIDだけを知り、提供元は知らない。

| ファイル | 役割 |
|---|---|
| `src/lib/llm/catalog.ts` | 提供元とモデルの一覧（ID・表示名・一言・単価・代替モデル）。**正はここだけ**。クライアントからもimportできる |
| `src/lib/llm/types.ts` | 依頼（`LlmRequest`）・結果（`LlmResult`）・消費量（`LlmUsage`）の共通の型と、失敗を例外にする `throwIfLlmFailed()` |
| `src/lib/llm/runners.ts` | `runLlm()`。モデルの提供元に応じてアダプターへ渡す（`Record<LlmProviderId, …>`） |
| `src/lib/llm/run.ts` | `runLlmRecorded()`。呼び出し・使用量の記録・失敗の例外化。アプリの機能はここを使う |
| `src/lib/codex.ts` | 提供元「Codex CLI」のアダプター。`runners.ts` 以外からimportしない（`test/llm-catalog.test.ts`） |

いま呼び出せる提供元はCodex CLIだけ。`anthropic` は過去の使用量の記録を換算するためのモデルを持つだけで、呼び出し経路は無い（`LLM_RUNNERS.anthropic` が `null`。呼ぶと失敗し、別の提供元へは回さない）。

Hermesのチャット（`/chat`）はこの層を通らない。モデルを選ぶのはHermes Agent側で、Morrowは返ってきた消費量を記録するだけ（`src/lib/hermes/usage.ts`）。単価が一覧にあるモデル名なら金額の換算は効く。

## モデルを足す

`catalog.ts` の `MODEL_CATALOG` に1件足す。

- `choice: { hint }` を持たせると「モデル」の画面の選択肢になり、型（`ChatModelId`）にも入る。過去の記録の換算だけなら `null`
- `price` は100万トークンあたりのUSD。分からなければ `null`（推測しない）。単価はStatusHubの表の写しなので揃える
- 選べるモデルの並びは一覧の順
- 既定にするなら `src/lib/chat-model.ts` の `DEFAULT_MODELS`（設定を触っていない利用者の挙動が変わる）
- 使えるか分からないモデルには `fallback`（同じ提供元のモデルID）を付ける

過去のモデルの行は消さない（使用量の金額が出なくなる）。

## 提供元を足す

1. `catalog.ts` の `LlmProviderId` と `LLM_PROVIDERS` に足す（`versionOf` は版をIDから導けないなら空を返し、版は `label` に含める）
2. アダプターを作る。`(request: LlmRequest) => Promise<LlmResult>` の形で、次を守る
   - `usage.inputTokens` はキャッシュに載らなかった分だけ。分からない回は `usage: null`
   - 失敗は投げずに `errorMessage`、中断は `interrupted: true` で返す
   - 持たない能力（`webSearch`・`mcpServers`）を指定されたら、黙って無視せず失敗を返す
   - 外から来た文章をモデルへ渡すので、シークレットが見える環境で道具を実行させない
3. `runners.ts` の `LLM_RUNNERS` に登録する（`Record` なので書き忘れは型で落ちる）
4. モデルを足す（上の節）
5. 提供元を前提にした利用者向けの文言を直す（「モデル」の画面の「ChatGPTサブスクの利用枠」の説明・使用量グラフの金額の注記）
6. APIキーが要るなら `.github/secrets-manifest.tsv`・`deploy.yml`・`.env.local.example` へ足す。依存パッケージの追加は事前に確認する

提供元で分岐を書くときは `Record<LlmProviderId, …>` か、`switch` と網羅検査（`never`）にする。「Xでなければ既定」の2択にしない。
