# Discordを使わなくなった後の、Hermes Agentの役割の行き先（#729・#1853）

**Discordはもう使っていない（2026-12-28確認）。Hermes Agentへの指示の受け口はMorrowのチャット（`/chat`）だけ。**

#729では、Morrowのチャットを足した後もDiscord（subpc・default profile）を残し、通知の受信・その場の操作・開発運用を任せると決めた。
この決定は取り下げた（#1853）。当時の設計は、このファイルの履歴（#1853より前）にある。

## Discordに残すとしていた役割の行き先

| 役割 | Discordでの形 | 行き先 |
|---|---|---|
| 指示・相談 | 自由会話 | Morrowのチャット |
| 新着メールの通知 | 全メールのミラー投稿 | Morrowの「必要なメール」のPush（#683）と `/mail`。**全メールのミラーは置き換えない**（一覧は `/mail` で見られる） |
| 通知へのその場の操作 | リアクションでアーカイブ・詳細、スレッドでの追い質問 | メール画面のアーカイブと、本文の下の入力欄から始めるチャット（#1284） |
| Hermesの完了・承認待ち | なし | MorrowのPush（`hermes-reply`・`hermes-approval`） |
| 電気・ガスの請求の取り込み結果 | 定期実行の結果の投稿 | Morrowのメール分析の自動反映（#1100）。定期実行の結果はMorrowの通知と確認待ち（#1855） |
| AIサブスクの残枠 | 残枠アラートの投稿 | ChatGPTの枠はチャットのヘッダーのゲージ（#1444）。**見に行く形だけで、減ったことを知らせる通知はMorrowに無い**。Claudeの枠はMorrowには出ない（両方の残枠はops-dashboardの画面で見る） |
| Issueの起案 | 専用チャンネル | Morrowのチャットの確認カード（#1281） |
| シェル・ファイル作業 | default profileの道具 | Claude Code（IssueDeckのセッション）。Morrowのprofileには持たせない（`hermes-actions.md`） |

- **Discordを通知先・指示の入口として新しく足さない。** Hermesとメールの用件で端末を鳴らすのはMorrowだけ
- 要確認メールだけをDiscordへ送っていた `gmail_action_triage.py` は再開しない（Morrowの「必要なメール」と役割が同じ）

## subpc側の停止（2026-12-28。guchi-apps/subpc#171）

default profileのgatewayのDiscord接続は無効にし、メールの通知とDiscord専用の補助の定期実行は一時停止した（削除はしていない）。
手順と注意（`deliver` が `local` でもDiscordのAPIを直接呼ぶスクリプトがある）はsubpcの `docs/hermes.md` が正。

- 電気・ガスの請求の取り込み（`kepco_bill_auto_import.py`）はkurashioへの書き込みが本体なので動き続け、配信先は `local`。
  実行結果はMorrowへ送られる（#1855。`docs/utility-bill-report.md`）
- Morrowの自動反映（`src/lib/mail/utility-bill.ts`）と重なっても、すでにある請求月の行は書き換えないので二重にならない
- 請求メールの家計簿への取り込み（`import_payment`）も、`gmailMessageId` が同じなら2回目は `duplicate` になる

## default profileとの分離（引き続き有効）

- **セッション・記憶は共有しない。** profileは `HERMES_HOME` ごと分かれ、`state.db`・`sessions`・`memories` が別になる（#725で実測）。
  台帳の事実は台帳（AIDE経由）から引くので、共有しなくても困らない
- **`hermes profile create <名前> --clone` は作成時点の記憶を写す**（`config.yaml`・`.env`・`SOUL.md`・`memories/MEMORY.md`・`memories/USER.md`・スキル・プラグイン。
  Hermes v0.22.5 `hermes_cli/profiles.py`）。作成後に `MEMORY.md`・`USER.md` を空にする。手順の正は `hermes-actions.md` の「Morrow専用profileの設定」
- **cronとボットトークンは写らない。`--clone-channels` は付けない**（付けると同じDiscordボットへ繋ぐ）
