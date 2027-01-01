# 外部ツール（AIDE MCP等）の契約（#854）

MorrowはAIDEのMCPの道具を呼ぶ。道具の実装は別リポジトリ（`guchi-apps/aide`）にあり、**リリース候補のレビューは固定されたコミットの範囲しか読めない**ので、
契約がこのリポジトリに無いと「確認できない」ことが「確認待ち（要確認）」になってリリースが止まる（RC-31・#850。個別の原因は #853）。
このファイルと `test/external-tool-contracts.test.ts` が、Morrowが呼ぶ道具の**入力の契約**の正（リポジトリ内の根拠）。

## ルール（`CLAUDE.md` にも要約を置く）

外部の道具を呼ぶ処理を足す・変えるときは、**同じPRで次を残す**。

1. 入力の制約（必須・型・範囲・列挙・`additionalProperties`）を `test/external-tool-contracts.test.ts` の `SCHEMAS` へ足し、呼び出し引数が範囲内であることをテストで固定する
2. 応答を読む処理は、実応答の例をテスト（`test/*.test.ts` の「◯◯の契約」）に置き、パーサーがそのまま読めることを確かめる
3. 確かめた日付と方法（実物を読み取りで呼んだ／AIDEの `tools/list`）を、テストのコメントかこのファイルに書く

契約が文章（`CLAUDE.md`）にしか無い・「未確認」と書いてあるまま呼び出しを足さない。

## 呼んでいる道具と契約の置き場

道具名は2026-11-29にaide#927の改名後のものへ揃えた（#1263。`guchi-apps/aide` のdevelopの `src/mcp/tool-profiles.ts` と照合。
入力・応答の定義は改名前に確かめた内容のまま）。

入力定義は2026-11-09にAIDEの `tools/list`（Claude CodeのAIDEコネクタ）から写した。全道具 `additionalProperties: false`。

| 道具 | 呼び出し元 | 引数 | 入力の制約 | 応答の例を置いているテスト（目安。足りない道具は追加する） |
|---|---|---|---|---|
| `list_events`（読み） | `dashboard/aide.ts`・`mail/link.ts`・`mail/suggest.ts`・`mail/link.ts` の `lookupLinkTarget()`（#1388。Hermesの紐づけの提案と分析の紐づけの実行）・`scheduleCandidates()`（#1411。分析の候補） | `{days:3}`／`{days:1,offsetDays}`／`{offsetDays:-7,days:14}`／`{date,days:1}` | `days` 1〜14・`offsetDays` -31〜90・`date`はYYYY-MM-DD。`travels[]` は `{id, title, origin, destination, mode, startTime, endTime, estimated}`。`id` はaide#962から返る（2026-12-05に実物を呼んで確認）。`id` の無い移動は紐づけない | `dashboard-parse`・`mail-link`・`mail-suggest` |
| `get_weather`（読み） | `dashboard/aide.ts` | なし | 引数なし | `dashboard-parse` |
| `list_tasks`（読み） | `mail/link.ts`・`hermes/today-context.ts`・`pending/pending.ts`（#1421。確認待ちの「今日やる」） | `{status:"open",dateField:due/planned/none,limit:100,cursor?}`（link・today。#1212で揃えた） | `status` open/completed/skipped・`limit` 1〜100・`cursor`・`dateField` due/planned/none・`from`・`to`。**`dateField` を省くと `due`（期限のあるタスクだけ）**で、絞り込みは1ページ取得後なので0件でも `hasMore` がある（2026-11-27にYoteiFlowの `api/internal/tasks/route.ts` と実呼び出しで確認。#1211） | `mail-link`「list_tasks の契約」（#853）・`mail-tracking-task` |
| `get_task`（読み） | `mail/tracking-task-server.ts`（#1211）・`pending/pending.ts`（#1421） | `{taskId}` | `taskId` 必須。scopeは `tasks:read`。応答 `{task:{id,title,status,due,planned,memo,version,…}}`（2026-11-27に実呼び出しで確認） | `mail-tracking-task` |
| `update_task`（書き） | `mail/tracking-task-server.ts`（`callTaskMemoWriteToolJson`。#1211） | `{taskId,version,memo}` | `taskId`・`version` 必須・`memo` は2000字まで。**`idempotencyKey` の引数は無い**。版が違えば `{ok:false,kind:"conflict"}`（`isError` は立たない）。成功は `{task:{…}}`。2026-11-27に `tools/list`・AIDEの `src/mcp/tools/tasks.ts`・YoteiFlowの更新APIのソースで確認（書き込みは実物未呼び出し） | `mail-tracking-task`・`external-tool-contracts` |
| `update_task`（書き。日付） | `mail/task-date-server.ts`（`callTaskDateWriteToolJson`。#1584） | `{taskId,version,planned}` または `{taskId,version,due}` | `planned`・`due` は `YYYY-MM-DD` か、タイムゾーン付きの日時（`+09:00`）。版違い・成功の形は上の行と同じ。2026-12-12にAIDEの `src/mcp/tools/tasks.ts` で引数の形を確認（日付の書き込みは実物未呼び出し） | `mail-task-date`・`external-tool-contracts` |
| `complete_task`（書き） | `pending/pending.ts`（`callTaskCompleteToolJson`。#1421。確認待ちの画面で「完了」を押したときだけ） | `{taskId,version,idempotencyKey}` | 3つとも必須・`additionalProperties:false`。`idempotencyKey` はASCIIの空白を除く1〜191字（Morrowは `morrow-complete:<taskId>:<version>`）。失敗は `isError` ではなく `{ok:false,kind,reason}`（版の違いは `kind:"conflict"`）。成功は `{task:{…}}`。繰り返しのタスクは次回分が1回だけ作られる。**この経路の完了では、元メール（`sourceMail`）はアーカイブされない**（YoteiFlowの画面で完了したときだけ確かめる）。2026-12-05に `tools/list`・AIDEの `src/mcp/tools/tasks.ts`・YoteiFlowの `docs/internal-api.md` で確認（実物は未呼び出し） | `pending`・`external-tool-contracts` |
| `upload_issue_image`（書き） | `hermes/issue-image.ts`（`callIssueImageUploadToolJson`。#1282） | `{dataBase64,mimeType}` | 両方必須。`mimeType` は png/jpeg/gif/webp/svg で中身の署名と一致すること。画像は10MBまでだが、**MCPの受け口は本文1MBまで**なのでMorrowは750,000バイトで切る。成功は `{status:"uploaded",url,filename,markdown}`、`url` は `https://<IssueDeck>/api/issues/images/<UUID>.<拡張子>`。未設定は `{status:"not_configured",reason}`（`isError` は立たない）、失敗は `{status:"error",reason}`。削除・上書きは無い。2026-11-29に `tools/list`・AIDEの `src/mcp/tools/issue-deck.ts`・`src/mcp/transport.ts` のソースと `dryRun` の実呼び出しで確認（アップロードは実物未呼び出し） | `hermes-issue-image`・`external-tool-contracts` |
| `get_dev_status`（読み） | `hermes/issue-repos.ts`（#1311） | なし | 引数なし。応答は `{configured, org, repos[].{name, pushedAt, …}, …}`。`repos` はarchivedを除く直近90日にpushのあったもの（上限は既定20件）で新しい順。未設定は `configured:false`。2026-11-29に実呼び出しで確認（18件中18件） | `hermes-issue-repos` |
| `get_service_quotas`（読み） | `quota/chatgpt-quota.ts`（#1444。チャットのヘッダーのChatGPT残り枠） | なし | 引数なし・scope不要。応答は `{checkedAt, configured, ok, complete, problems[], unavailable[], note, aiUsageFetchedAt, quotas[].{name, remainingPercent, resetsAt, windowSeconds}}`。Morrowが読むのは `name` が `ChatGPT 5時間`・`ChatGPT 週間` の行だけ。値はops-dashboardの集約で、`quotas` が空でも「余裕がある」という意味ではない（理由は `unavailable`）。2026-12-05に実物を呼んで確認 | `chatgpt-quota` |
| `list_pending_work_records`（読み。scope `work:read`。#1556・#1577） | `secretary/work-check.ts`（仕事の開始を合図に、出張・年休の申請漏れを確かめる） | なし | 2026-12-12にYoteiFlowの `docs/internal-api.md`「`GET /api/internal/work/pending`」とAIDEの道具の説明で確認（AIDEはそのまま返し `ok: true` を足す）。2026-12-12、本番の Morrow からの呼び出しが成功した（AIDE の呼び出し記録で `ok=true`）。応答の中身は直接見ていない。取得失敗・形の不一致のログは出ず、通知が届くことは本人が確認した。応答は `{ok:true, timeZone, today, records:[{id, kind:"business_trip"\|"annual_leave", startDate, endDate, todos:("pre_apply"\|"post_register")[], path}]}`（`post_register` は出張のみ。`path` はYoteiFlowの勤務画面）。判定の正はYoteiFlowの `workTodos()`。失敗は `isError: true` と `{ok:false, kind, reason, next}`（`records` は無い）。失敗・形が違う応答・要素があるのに1件も読めない応答・未接続は通知せずログに残す（空配列は「未了なし」） | `secretary-work-check` |
| `get_balances`（読み） | `mail/withdrawal.ts` | なし | 引数なし。応答は `{source, empty, balances[].{name, amount, lastUpdatedAt, kind?}}`。`source` は `zaim`／`moneyforward`（Zaimの巡回が止まっている間だけME）。MEの行は `kind`（`deposit`／`liability`。負債はマイナス）を持ち、同名の行には番号と金額が付く。Morrowは `liability` の行を照合と選択肢から外す（#1896）。2026-12-31にAIDEのdevelop（`src/core/views/money-mf.ts`。aide#1214）のソースで確認（実物は未呼び出し）。2027-01-01に本番の応答（`source: moneyforward`）を読み、`balances[].{account, name, amount, kind, lastUpdatedAt}` がパーサーと一致することを確かめた（#1900。実際の値はリポジトリに置かない）。当日に更新の無い行は `lastUpdatedAt` が前日以前の時刻になり、24時間を超えると判定しない | `mail-withdrawal` |
| `list_subscriptions`（読み） | `mail/subscription-match.ts`（#884） | `{}` | `name`・`includeEnded`・`includeHistory`（すべて任意）。2026-11-14に `tools/list` と実呼び出し（`name:"JAF"`）で確認。応答の `variableAmount`（金額が毎回変わる契約。真なら `amount` は見込み額で請求額と違ってよい）・`estimateBasis`（`PAYMENTS`/`MANUAL`/null）・`lastPayment`（`{date,amount}`/null）は2026-11-28に asset-manager#1670 の `app/api/subscriptions/route.ts` の差分で確認（AIDEは応答をそのまま返す。実呼び出しでは未確認）。Morrowが読むのは `variableAmount` だけで、無ければ固定として扱う（#1221） | `mail-subscription-match`（実応答の形） |
| `list_card_withdrawals`（読み） | `mail/withdrawal.ts`（#910）・Hermesのチャット（引き落とし予定を聞かれたとき） | `{days:62}` | `days` 1〜62（省略で30日）。2026-11-15に guchi-apps/aide#856 のソースと asset-manager#1446 の `route.ts`・サービスで確認（コネクタ未更新のため `tools/list` ではない）。応答は `withdrawals[].{cardId, cardName, bankName, paymentDate, amountJpy, billedAmountJpy, paidAmountJpy, estimatedAmountJpy, source, confirmation.sourceKey}`。asset-manager#1653以降、`amountJpy` は引き落とされる残り（請求額−済み額）で、請求額は `billedAmountJpy`、済み額は `paidAmountJpy`（2026-11-26に asset-manager の `develop` の `lib/ledger-card-withdrawal-service.ts` で確認。実呼び出しでは未確認）。メールの額との比較は `billedAmountJpy`、無ければ `amountJpy`（#1204） | `mail-withdrawal`「カード引き落とし見込みとの突き合わせ」 |
| `confirm_card_withdrawal`（書き） | `mail/withdrawal.ts`（`callCardWithdrawalWriteToolJson`。#910） | `cardId`・`paymentDate`・`amount`・`sourceKey`（冪等キー）・`note` | `paymentDate`・`amount`（0〜1億の整数）・`sourceKey`（191字以内）必須。`cardId` か `cardName`。`additionalProperties:false`。同じ `sourceKey`・同じ中身は `unchanged`、中身違いは409、同じカード・日の別キーは `replaced`（`previousAmountJpy`）。取り消し（見込みへ戻す）の道具はAIDEに無い | `external-tool-contracts`「カード引き落とし見込みの呼び出し」 |
| `list_utility_bill_contracts`・`get_utility_bill`（読み） | `mail/utility-bill.ts`（#1100） | `{kind}`／`{kind,contractKey,billingMonth}` | `kind` electricity/gas。`billingMonth` は YYYY-MM（`sourceMessageId` とは同時に指定できない）。OAuthのscopeは `kurashio-bills:read`。2026-11-19に `~/apps/aide` の `src/mcp/tools/kurashio-bills.ts` で確認（契約候補は `{status:"ok",contracts:[{contractKey,planName,latestBillingMonth}]}`、保存済みは `{status:"found",record:{amountYen,usageValue,usageUnit,…}}`／`not_found`）。`found`・`not_found` 以外の応答は照会の失敗として扱う。契約を1つに決められないときは候補すべての行を読み、書かない（#1200） | `mail-utility-bill` |
| `import_utility_bill`（書き） | `mail/utility-bill.ts`（`callUtilityBillWriteToolJson`。#1100） | `billingMonth`・`kind`・`contractKey`・`amountYen`・`usageValue`+`usageUnit`・`planName`・`sourceLabel`・`receivedAt`・`sourceMessageId`・`confidence` | `billingMonth`・`kind`・`contractKey`・`sourceMessageId`・`confidence`（0〜1）必須。`amountYen` は0〜100万の整数（無いと `insufficient_data`）。`usageUnit` だけの指定は断られる。**`confirmNewContract` は付けない**（候補に無い契約は `contract_unresolved` で止める）。OAuthのscopeは `kurashio-bills:write`。既存の行は書き換えず、同じ内容は `duplicate`・値違いは `conflict`（訂正の道具は無い）。`conflict`・`contract_unresolved`・`unverified`・`unknown` は `isError` で返る（`McpCallError.status`） | `mail-utility-bill`・`external-tool-contracts` |
| `create_task`（書き） | `mail/suggest.ts`（`callWriteToolJson`） | `title`・`due`・`planned`・`memo`・`idempotencyKey`・`sourceMail`（`sourceMail` は `{messageId, subject?, from?, receivedAt?}`。YoteiFlowが完了時の元メールのアーカイブ確認に使う。冪等の照合に含まれる。`messageId` は `^[A-Za-z0-9_.~-]{1,320}$`、件名300字・差出人200字まで。2026-11-30にAIDEの `src/mcp/tools/tasks.ts` とYoteiFlowの `src/lib/mail-link.ts`・`docs/internal-api.md`（どちらも本番反映済みの `main`）で確認、実物は未呼び出し。#1298）（`due`/`planned` は `YYYY-MM-DD` か、時刻があるときはタイムゾーン付き `2026-11-20T15:00:00+09:00`。タイムゾーン無しの日時は `invalid`。aide#857・#927。**本番のAIDEが対応してから本番へ出す**） | `title`・`idempotencyKey` 必須 | `mail-suggest` |
| `create_event`（書き） | `mail/suggest.ts` | `title`・`date`・`endDate`・`startTime`+`endTime`・`location`・`calendarId`・`description` | `title`・`date` 必須。時刻は両方か両方省略（Morrowは開始だけ読めたら終了を1時間後で補う。#927）。`endDate` は時刻ありの予定だけ。`description`（カレンダーの説明欄。8000字まで）はメールの提案のメモを渡す。2026-12-05に本番反映済みの main の AIDE `src/mcp/tools/create-event.ts` で確認（実物は未呼び出し。#1435）。`calendarId` は `list_events` の `events[].calendarId` | `mail-suggest` |
| `get_travel`・`get_event_note`（読み。#1435） | `note/server.ts`（メールのメモの提案・Hermesの確認カード） | `{travelId}`／`{eventId,calendarId}` | すべて必須。`get_travel` はOAuthのscope `travel:read`。応答は `{ok:true,travel:{title,note,…},googleExport}`／`{ok:true,id,title,note}`、失敗は `isError` ではなく `{ok:false,kind?,reason}`。`list_events` の予定の `description` は300字で切れるので読みに使わない。2026-12-05にAIDEのdevelop（`src/mcp/tools/notes.ts`・aide#975）とYoteiFlowの `api/internal/travels/[travelId]/route.ts` のソースで確認（本番反映前で実物は未呼び出し） | `schedule-note`・`external-tool-contracts` |
| `append_travel_note`・`replace_travel_note`・`append_event_note`・`replace_event_note`（書き。#1435） | `mail/suggest.ts`（`callNoteWriteToolJson`。メールの提案を押したときだけ）・`hermes/proposals.ts`（置き換えの承認後） | `{travelId,text}`／`{eventId,calendarId,text}` | すべて必須。`travelId` は200字まで。移動のメモは結合後2000字まで（`note_too_long`）、予定は8000字まで。追記は空を断り、置き換えの空は消去（Morrowは空を送らない）。繰り返しの元の予定・複数日の終日予定は変えられない。移動はscope `travel:write`。成功は `{ok:true,id,note,previousNote}`、失敗は `{ok:false,kind,reason,executed?}`（`executed:"unknown"` は保存されたか不明）。**追記は冪等でない**ので、結果が分からないときは読み直して確かめる。確認の仕方は同上 | `schedule-note`・`external-tool-contracts` |
| `import_payment`（書き） | `mail/suggest.ts`・Hermesの承認 | `gmailMessageId`・`date`・`confidence`・`review:true` ほか | `gmailMessageId`・`confidence`(0〜1) 必須。`amount` は整数1以上。`review:true` なら `place`・`amount` 省略可。`items` は1〜100件で `name`・`amount` 必須。`usage` は32文字以内の文字列で、`items` があると品名へ足されないので電気・ガス（`250kWh`・`12m3`）は `items` を送らない（#1202）。`lineKey`（任意・`^[A-Za-z0-9:._-]{1,64}$`）は1通に別々の支払いが複数あるときだけHermesの承認が送り、同じメールでもキーが違えば別の支出になる（#1882。asset-manager#2178・aide#1191。**どちらも本番へ出てから使える**） | `mail-suggest`・`mail-utility-bill` |
| `delete_event`（書き） | `hermes`（`previewDeleteEvent`・承認後の実行） | `eventId`・`calendarId`・`title`（確認は `dryRun:true`） | 3項目必須 | `hermes-proposal` |
| `create_subscription` ほかサブスク3本（書き） | Hermesの承認 | Hermesの提案の引数をそのまま検証して渡す | 入力定義は未固定（下記） | `hermes-proposal` |
| `preview_salary`（書き扱い）・`commit_salary`（書き） | `mail/salary.ts`（`callSalaryWriteToolJson`。#1170） | `mailbox`（AIDE応答の `owner`）・`gmailMessageId`・`pdfBase64`（＋commitは `previewId`・`previewToken`） | `mailbox` はメールアドレスの形・255字、`pdfBase64` はデコード後700,000バイトまで・先頭 `%PDF-`。OAuthのscopeは `salary-agent:read`（preview）・`salary-agent:write`（commit）。previewの応答は `{previewId, previewToken, approvalUrl, salaryDate:{year,month,candidate}, lines[], unassignedLabels[], totals:{computed,pdf,difference}, blockers[{code,message}], existing:{alreadyImportedSalaryId,sameDateSalaryId}, canSave}`。パスワード付きは `isError`＋`code:"needs_password"`。commitの成功は `{status:"saved_unverified", registered:true, salaryId}`、`already_registered`・`not_approved`・応答待ち切れの `unknown` は `isError`（`McpCallError.body`）。2026-11-24に `~/apps/aide` の `src/mcp/tools/salary-agent.ts` と asset-manager の `lib/payroll/agent-import-server.ts` のソースで確認（実物は未呼び出し） | `mail-salary`・`external-tool-contracts` |
| `get_salary_approval_status`・`get_salary`（読み） | `mail/salary.ts`（#1170） | `{previewId}`／`{salaryId}` | どちらも `^[A-Za-z0-9_-]{1,64}$`。承認状態は `{status:"ok", previewId, approval: pending/approved/rejected/consumed/expired}`、読み戻しは `{status:"found", salary:{id, salaryDate, grossSalary, netSalary}}`／`not_found` | `mail-salary` |

### Hermesが呼ぶ金融情報の読み取り（#1598・aide#1020。Morrowのサーバーは呼ばない）

Hermes（morrow profile）が許可リストで呼ぶ。`test/external-tool-contracts.test.ts`「Hermesが呼ぶ金融情報の読み取り」が入力と、評価のスタブの応答の形を固定する。**2026-12-12にAIDEのmain（`src/mcp/tools/finance.ts`）と、asset-managerのmain（`docs/finance-api.md`・`lib/finance-summary.ts`）のソースで確認し、道具が本番のAIDEの一覧にあることもClaude CodeのAIDEコネクタで確かめた**（実値は呼んでいない）。改名表（`RENAMED_TOOLS`）に旧名は無く、この名前だけで呼ぶ。専用のscopeは無い。

| 道具 | 入力 | 応答（主な項目） |
|---|---|---|
| `get_ledger_balances` | `purpose`（任意。`INVESTMENT`・`SAVINGS`・`LIVING`・`EMERGENCY`・`CREDIT_CARD`・`LIABILITY`） | `accounts[].{id,name,groupName,kind,purpose,purposeLabel,amountJpy,ledgerBalanceJpy,valuationRecordedOn}`・`byPurpose[].{purpose,label,count,totalJpy}` |
| `get_investment_performance` | なし | `asOf`・`totalValueJpy`・`totalCostJpy`・`profitJpy`・`profitRatePercent`・`changes.{sincePreviousRecordJpy,sevenDaysJpy,thirtyDaysJpy}`（比べる記録が無ければnull）・`categories[]` |
| `get_subscription_breakdown` | `limit`（任意。1〜50。既定10） | `monthlyTotalJpy`・`activeCount`・`byPaymentMethod[]`・`byLabel[]`・`top[]`・`unconvertedNames[]` |
| `list_credit_cards` | `days`（任意。1〜366。既定30） | `period.{from,to}`・`totalSpendingJpy`・`cards[].{id,name,numberTail4,rewardRatePercent,accountName,spendingJpy,sharePercent,sharedAccount,estimatedRewardJpy}`・`weightedRewardRatePercent` |

失敗は `isError` で、Asset Managerが未対応の版のときも失敗になる（HTMLは返らない）。

### Hermesが呼ぶメールの読み取り（#1151・aide#905。Morrowのサーバーは呼ばない）

Hermes（morrow profile）が許可リストで呼ぶ。Morrowの評価のスタブ（`hermes-bridge/eval/stub-aide.ts`）と表示名（`tool-labels.ts`）がこの形に依存するので、`test/external-tool-contracts.test.ts`「Hermesが呼ぶメールの読み取り」が入力と、スタブの応答が形・上限に収まることを固定する。**2026-11-24にaide#905の実装（guchi-apps/aide PR #906・`src/mcp/tools/mail.ts`・README「メールの検索・取得（MCP）」。developへマージ済み）のソースで確認した**（実物は本番反映前で未呼び出し）。

| 道具 | 入力 | 応答 | scope・失敗 |
|---|---|---|---|
| `search_mail` | `query`（必須・1〜200字。Gmailの検索式可、追加アカウント〔IMAP〕は語の全文検索だけ）・`view`（`inbox`/`all`。既定 `all`）・`limit`（1〜20。既定10） | `{partial, failedAccounts[], messages[].{id, from, subject, receivedAt, snippet(200字), unread, inInbox}}`。`receivedAt` はISO8601（UTC）か `null`。ゴミ箱・迷惑メールは対象外。0件は `messages: []` | `mail:read`（無ければ道具の一覧に出ない）。本人記録の無い古いトークン・持ち主でない・取得できないは `isError`（どれも「メールが0件という意味ではありません」を含む文） |
| `get_mail` | `ids`（必須・1〜5件の文字列。重複は1つにまとめる） | `{notice, messages[].{id, from, to, subject, receivedAt, body(1通3,000字), truncated}, missing[]}`。HTMLだけの本文はタグを除いたテキスト。全体12,000字を超えた分は後ろの通から削って `truncated: true`。見つからないidは `missing`（全体は失敗にしない）。添付は返さない | 同上 |

### 各アプリの目録と取得（#1600・aide#1023。Morrowのサーバーは呼ばない）

Hermes（morrow profile）が許可リストで呼ぶ読み取りだけの道具。どのアプリがつながり、どんな情報があるかはAIDE側の設定と各アプリの目録で決まり、**アプリや情報が増えてもMorrowは変えない**。2026-12-12に `guchi-apps/aide` のdevelop（`src/mcp/tools/app-data.ts`・`docs/app-data-contract.md`）のソースで確認した（本番反映前で、実物は未呼び出し）。`test/external-tool-contracts.test.ts` が入力と評価のスタブの形を固定する。

| 道具 | 入力 | 応答 | scope・失敗 |
|---|---|---|---|
| `list_data_sources` | なし | `{ok, apps[].{app, ok, sources[].{name, description, params[], fields[]}}}`。目録を取れなかったアプリは `ok:false`・`kind`・`reason` | `data:read`（まとめた権限 `assistant` に含まれる）。1つも取れない・未設定は `isError` |
| `query_data` | `app`・`source`（必須）・`params`（目録の条件だけ）・`limit`（1〜50。既定20） | `{ok:true, app, source, count, items[], hasMore, note?}`。`items` の項目は目録の `fields` だけ。空配列は「0件」 | 同上。失敗は `isError` と `{ok:false, kind, reason, next}`（`items` は無い）。`kind` は `not_configured`・`unknown_app`・`unknown_source`・`invalid_params`・`unauthorized`・`upstream_error`・`timeout`・`bad_response` |

### 島の飾り（#1863・aide#1154・kurashio#956）

Hermes（morrow profile）が許可リストで呼ぶ。Morrowのサーバーは呼ばない。**2026-12-29に `guchi-apps/aide` のdevelop（PR #1156の `src/mcp/tools/kurashio-island.ts`）のソースで確認した**（本番反映前で、実物は未呼び出し）。`test/external-tool-contracts.test.ts` が入力を、`test/hermes-stream-view.test.ts` が結果カードの読み方を固定する。

| 道具 | 入力 | 応答 | scope・失敗 |
|---|---|---|---|
| `add_island_item` | `idempotencyKey`（必須・半角英数字と `. _ : -` の64字まで）・`kind`（必須・小文字と数字と `_ -` の20字まで）・`name`（必須・20字まで）・`art`（必須・文字列の配列。幅14×高さ10まで）・`date`（`YYYY-MM-DD`。未来は不可）・`afloat` | `{status:"created"\|"duplicate"\|"filled", id}` | `kurashio-island:write`（`assistant` に含まれる）。失敗は `isError` と `{status, reason}`（`invalid`・`not_configured`・`unauthorized`・`unsupported`・`failed`・`unknown`）。`invalid` は `problems[]`・`limits` を足す |

### 買い物リスト（#1258・aide#926、区分は#1280・aide#938、編集・削除は#1607・aide#1027）

Hermes（morrow profile）が許可リストで呼ぶ。**`delete_shopping_item` だけは許可リストに入れず、Morrowのサーバーが呼ぶ**（削除前の `dryRun` と確認カードの承認後。接続のscope `shopping:write` はまとめた権限 `assistant` に含まれる）。編集・削除の2本は2026-12-12にaideのmain（PR #1030）のソースで確認した（実物は未呼び出し）。**2026-11-29に `guchi-apps/aide` のdevelop（`src/mcp/tools/shopping.ts`・`src/core/connectors/notion/shopping.ts`）のソースで確認した**（本番反映前で、実物は未呼び出し）。区分 `wanted` は同日にaideのPR #940マージ後のdevelopで確認した（同じく本番反映前）。`wanted` は `true`＝欲しいもの（Notionの `ほしい物`）、`false`＝買うもの。`test/external-tool-contracts.test.ts` が入力と一覧のスタブの形を、`test/hermes-stream-view.test.ts` が結果カードの読み方を固定する。

| 道具 | 入力 | 応答 | scope・失敗 |
|---|---|---|---|
| `list_shopping_items` | なし | `{ok:true, items[].{id, name, category, priority, memo, purchased, wanted}, hasMore, categories[]}`。未購入だけ | `shopping:read` |
| `add_shopping_item` | `name`（必須・200字まで）・`wanted`（必須の真偽値。省略は `invalid`）・`category`（100字まで。カンマ不可）・`priority`（`高`/`中`/`低`。省略時 `中`）・`memo`（2000字まで）・`dryRun` | `{ok:true, created, item}`。同名の未購入があれば区分が違っても作らず `created:false`・`reason`（`item.wanted` がある側）。`dryRun` は `wouldCreate` を足し、作らない（`item` に `id` が無い） | `shopping:write` |
| `mark_shopping_item_purchased` | `itemId`（必須）・`purchased`（省略時 `true`）・`dryRun` | `{ok:true, changed, item}`。`dryRun` は `wouldChange` | `shopping:write`。固定のリストの行でなければ `not_found` |
| `update_shopping_item` | `itemId`（必須）・`name`・`wanted`・`category`（`null` で消す）・`priority`・`memo`（全体を置き換え。`null` で消す）・`dryRun`。変える項目を1つ以上 | `{ok:true, changed, item}`。`item` は変更後。`dryRun` は変更前の `item` と `wouldChange` | `shopping:write`。同上 |
| `delete_shopping_item` | `itemId`（必須）・`dryRun` | `{ok:true, deleted, item}`。`item` は削除前の値。`dryRun` は `deleted:false` | `shopping:write`。Notionのゴミ箱へ移す。削除済みは `not_found` |

失敗は `isError` ではなく `{ok:false, kind, reason}`（`kind`: `unauthorized`・`invalid`・`not_found`・`unavailable`・`unknown`。トークン未設定も `unavailable`）。

### 活動記録（#1287・aide#939。Hermesと、チャットの活動記録カード）

Hermes（morrow profile）が許可リストで呼ぶ。Morrowのサーバーはチャットの活動記録カード（#1466。`src/lib/activity/`）で `get_activity_status`・`start_activity`・`stop_activity` だけを呼ぶ（書き込みは `ACTIVITY_WRITE_TOOLS`）。**2026-12-05にAIDEのコネクタの inputSchema で、`start_activity` の `expectedTitle`・`expectedStartedAt`（記録していなければ両方null）・`idempotencyKey`（8〜191文字・空白なし）が必須と確認**（応答は実物を未呼び出し）。**2026-11-29に `guchi-apps/aide` のdevelop（PR #941・`src/mcp/tools/activities.ts`・`src/core/connectors/dayspan/activities.ts`）と `guchi-apps/yoteiflow` のdevelop（`docs/internal-api.md`）のソースで確認した**（本番反映前で、実物は未呼び出し）。時刻の入力はYoteiFlowの設定タイムゾーンの `YYYY-MM-DDTHH:mm`。

| 道具 | 入力 | 応答（`ok:true` に続く項目） | scope |
|---|---|---|---|
| `get_activity_status` | なし | `timeZone`・`running{title, startedAt, startedAtLocal}`か`null`・`presets[].{id,name}`・`recordsAvailable` | `activity:read` |
| `list_activity_records` | `from`・`to`（YYYY-MM-DD。省略時は今日までの7日・最大31日） | `timeZone`・`range`・`records[].{id, calendarId, title, start, end, startLocal, endLocal, minutes}` | `activity:read` |
| `start_activity` | `title` か `presetId` の一方・`expectedTitle`・`expectedStartedAt`・`idempotencyKey`（必須）・`startedAt`・`dryRun` | `status`（`started`/`already_running`）・`running`・`saved`（切り替えで保存した時間帯か`null`） | `activity:write` |
| `stop_activity` | `expectedTitle`・`expectedStartedAt`（必須）・`endedAt`・`dryRun` | `saved{start, end}` | `activity:write` |
| `update_running_activity` | `startedAt`・`expectedTitle`・`expectedStartedAt`（必須）・`dryRun` | `running` | `activity:write` |
| `update_activity_record` | `recordId`・`calendarId`・`expectedTitle`（必須）・`title`・`start`・`end`（1つ以上）・`dryRun` | `record` | `activity:write` |

**睡眠の終了の確認（#1563）**: 保留した通知がある間だけ、15分ごとの `/api/briefing` が `get_activity_status` の `running` を読む（`src/lib/secretary/events.ts` の `flushHeldByActivityStatus()`）。`running` が `null` なら起きた、`title` が「睡眠」なら睡眠中、別の名前で開始が睡眠の開始と10分以上離れていれば起きた、近ければ名前を変えた睡眠かもしれないので判定しない。読めなかった回は睡眠中のまま（12時間の上限に任せる）。要 `activity:read`（`presets.ts` が求める `assistant` に含まれる。付いていなければ利用者の繋ぎ直しが要る）。形は `test/secretary-events.test.ts`・`parseActivityStatus()`。

書き込みの成功には `next` が付く。`dryRun` は `{ok:true, dryRun:true, wouldSend, note}`。失敗は `isError` ではなく `{ok:false, kind, reason, next}`（`kind`: `unauthorized`・`invalid`・`forbidden`・`not_found`・`conflict`・`unavailable`・`failed`・`result_unknown`。未設定の回は `kind` が無い）。

### `create_issue`（#1281）

Hermesの提案を利用者が「イシューを作成する」で承認したあと、Morrowのサーバーが呼ぶ（`HERMES_WRITE_TOOLS`）。2026-11-29にaideのmainのソースで確認（実物は未呼び出し）。

- 入力: `repo`（必須。ownerなし。`guchi-apps` 固定）・`title`（必須・200文字まで）・`body`・`labels`（省略時 `70.needs-decision`）・`dryRun`。OAuthの追加scopeは要らない
- 応答: 成功 `{ok:true, repo, number, url, labels, droppedLabels, warning?}`。**失敗も `isError` にならず `{ok:false, reason}`**
- 冪等キーは無い。AIDEは直前と同じリポジトリ・件名の起票を断るが、当てにせず結果不明のときは再実行しない

### AIDEのメールAPI（REST。MCPではない）の添付（#1101・aide#867）

`/api/mail/*` の契約の正はAIDEのREADME「Morrow向けのメールAPI（#795）」。#1101でMorrowが読み始めた項目と口は次のとおりで、`test/mail-body-images.test.ts`「添付の契約（aide#867）」が形を固定する。**2026-11-19時点でaide#867は未実装**（Morrowが先に契約を決めて起票した）。AIDEが出るまでは `attachmentId` が無いので、画面はファイル名だけを出す（壊れない）。

- 本文1件の `attachments[]` に `attachmentId`（開き直しても変わらない部品の識別子。英数字・`.`・`-`・`_`、64字まで）・`contentId`（`Content-ID` から `<>` を外した値）・`inline`（埋め込み）
- `GET /api/mail/messages/<id>/attachments/<attachmentId>` → `{ ok, owner, source, filename, mimeType, size, data（base64） }`。25MB超は413 `too_large`。`owner` はMorrowが照合する
- aide#867がマージされたら、実際の応答（Gmail・IMAP）で上の形を確かめ、ここに確認日を書く

### AIDEのメールAPIの一覧の表示（`view`。#1412）

`GET /api/mail/messages?view=` の各表示は、次のラベルをすべて持つメール（AND条件）を返す。2026-12-05に `guchi-apps/aide` の `main`（`4c0955d`）の `src/api/mail.ts`（`MAIL_VIEWS`）で確認した（ソースの確認で、実呼び出しではない）。IMAPの追加アカウントも `unread` は受信トレイの未読だけを返す（`src/core/connectors/imap-inbox/client.ts` の `targetFor()`）。

| `view` | ラベル |
|---|---|
| `inbox` | `INBOX` |
| `unread` | `INBOX`・`UNREAD`（受信トレイの未読。アーカイブ済みの未読は含まない） |
| `all` | なし |
| `trash` | `TRASH` |

AIDEには `starred` もあるが、Morrowは使わない。`src/lib/mail/list-ops.ts` が未読ビューから既読・アーカイブした行を外すのはこの定義が根拠で、`test/external-tool-contracts.test.ts`「AIDEのメール一覧の表示」が固定する。

### 未固定のもの（わかっている範囲）

- **サブスクの書き込み4本の入力定義**: 引数はHermesの提案から来る。入力の写しをこの表へまだ足していない。足すときは `SCHEMAS` とHermesの提案の検証（`proposal-core.ts`）を揃える（別Issue）
- **応答の形**は道具ごとにテストへ実例を置いている。`list_events`・`get_weather`・`get_balances` の応答は `dashboard-parse`・`mail-withdrawal` の例が根拠で、実物の取得日はテストごとに書く

## まとめた権限 `assistant`（#1599・aide#1022）

MorrowのAIDE接続が求める `assistant` は、AIDEが道具を呼ぶたびに次の権限へ展開する（`src/auth/oauth.ts` の `ASSISTANT_INCLUDED_SCOPES`・`expandScopes()`）。2026-12-12にAIDEの `main` のソースと、本番の認可サーバーのメタデータ（`scopes_supported` に `assistant` がある）で確認。**実際の認可と道具の呼び出しは、繋ぎ直しの後に確かめる。**

| 区分 | 権限 |
|---|---|
| 含まれる（読み書き） | `tasks`・`travel`・`shopping`・`activity` の `:read`・`:write` |
| 含まれる（読み取りのみ） | `work:read`・`work-reports:read`・`kurashio-bills:read`・`kurashio-energy:read` |
| 含まれない（Morrowが個別に求める） | `kurashio-bills:write`・`salary-agent:read`・`salary-agent:write` |
| 含まれない（Morrowは求めない） | `mail:read`・`location:read`・`kurashio-energy:write`・`work-reports:write`・`review-agent:*`・`worker-assignment:write` |

- トークンと認可の応答の `scope` は `assistant` のまま（展開した結果は載らない）。`get_connection_permissions` の `checks` は展開後の有無、`scopes` は付与されたそのまま
- 一覧はAIDE側で増減する。減らされた場合、その権限の道具は繋いだままでも断られる（画面には繋ぎ直しの案内が出るが、直らないので個別のscopeを `presets.ts` へ戻す）

## 契約が変わったことに気付く（手動の確認手順）

CIから実AIDEを呼ぶにはトークンが要るので、自動化はしない（要るなら別途判断）。AIDEが道具を変えた・増やしたと分かったとき、またはMorrowの呼び出しを変えたとき:

1. AIDEのコネクタ（Claude Code）から `tools/list` 相当で入力定義を確かめる（読み取りの道具は実際に1回呼んでよい。**書き込みの道具は呼ばない**・`dryRun` があるものだけ `dryRun:true`）
2. 表とテストの `SCHEMAS` を揃える
3. `docs/hermes-actions.md` の道具の分類表・`MCP_PRESETS` の `readTools`／`writeTools` も揃える

## レビュー側（issue-deck）

未確認範囲を「要確認」ではなく注記にとどめる／外部契約を固定して渡す、というレビューの仕様は `guchi-apps/issue-deck` の領分。Morrow側ではこのファイルとテストで根拠を置くところまでを担う。

### AIDEのメールAPIの `Message-ID`（`rfcMessageId`。#1417・aide#967）

**2026-12-05時点で aide#967 は未マージ**。実装中の差分（`src/api/mail.ts`・`gmail-inbox/message.ts`・`imap-inbox/client.ts`）を読んで確認した（実呼び出しではない）。`test/mail-linked.test.ts`「rfcMessageId の契約」が読み方を固定する。

- `GET /api/mail/messages/<id>` の `message.rfcMessageId`: `Message-ID` ヘッダー（`<` `>` を含む。印字できるASCIIの998字以内）。無ければ `null`
- 任意のクエリ `?rfcMessageId=<値>`: `<id>` で引けないとき同じアカウントのフォルダを探し直し、`message.id` に今のIDを返す。見つからなければ404 `not_found`。形の違う値は指定なしと同じ
- 値はログに出さない。AIDEが未対応の間は応答に無く、クエリも無視されるので、Morrowは従来の取得として動く
- aide#967がマージされたら、移したIMAPのメールを実際に引けることを確かめ、ここに確認日を書く

## MorrowがYoteiFlowへ出す口（`GET /api/mail/linked`。#1417・yoteiflow#1843）

`?owner=<利用者のメール>&kind=event|travel&targetId=<id>`・`Authorization: Bearer <共有トークン YOTEIFLOW_MAIL_LINKS_TOKEN>`。

- 200: `{ ok: true, mails: [{ messageId（今のID）, status: "ok" | "not_found" | "error", subject, from, receivedAt（ISO8601） }] }`。`ok` 以外の行は `subject`・`from`・`receivedAt` が `null`。該当する利用者・紐づけが無ければ `mails: []`。`targetId` がMorrowの保存できる長さ（120文字）を超える回も `mails: []`（その対象の紐づけは作れない）
- 失敗: 400（指定が不正）・401（トークン不一致）・500・502（利用の許可を確かめられない）・503（トークン未設定）。YoteiFlowは401・404・503を「まだ使えない構成」として空の一覧にし、500・502は「取得できなかった」と出す（yoteiflowの `main` の `src/services/mail/linked-mails.ts` で2026-12-05に確認）
- 予定の `targetId` は両側とも同じ値: Morrowは `list_events` の `events[].id`（YoteiFlowの `api/internal/schedule` の `event.id` をAIDEがそのまま返す）を保存し、YoteiFlowは予定の詳細の `event.id` で問い合わせる（2026-12-05に両リポジトリの `main` のソースで確認。画面の実機確認は yoteiflow#1846）
- 新しい順に最大10件を並列で取り、全体を15秒で打ち切る。1件の失敗はその行だけ `error`

## Google Places API (New)・Maps JavaScript API（近くのお店 #1769）

2026-12-19・29に公式ページで確認（分類の種類は Table A、要求の項目は Nearby Search・Text Search のページ）。実物は鍵の作成時に `searchNearby` が HTTP 200 を返すことだけ確認（#1772）。**この組み立てでの `searchText`・各分類の呼び出しと地図の表示は未確認**。呼び出しは `src/lib/places/fetch.ts`、組み立てと読み取りは `core.ts`、固定は `test/places.test.ts`。

- `POST https://places.googleapis.com/v1/places:searchNearby`（種類のある分類）と `…:searchText`（店名・料理名、そば・うどん・カレー）。ヘッダーは `X-Goog-Api-Key` と `X-Goog-FieldMask`（必須）
- Nearbyは `includedTypes`・`maxResultCount`（上限20）・`locationRestriction.circle`。Textは `textQuery`・`pageSize`（上限20）・`locationRestriction.rectangle`（矩形だけ。四隅の半径より遠い分はこちらで落とす）。どちらも `rankPreference: DISTANCE`・`languageCode: ja`・`regionCode: JP`
- 取る項目は `places.id`・`displayName`・`location`・`primaryTypeDisplayName`・`currentOpeningHours.weekdayDescriptions`・`attributions`。営業時間があるので **Enterprise SKU**（月1,000回まで無料。超えると1,000回あたり35USD）
- 応答は `{ places: [...] }`。0件は `places` が無い形も読む。`weekdayDescriptions` の並びはロケール次第なので曜日の名前で選ぶ
- 打ち切りは8秒。課金の対象なので取り直さない
- カードが描き直されると同じ検索がもう一度呼ばれるので、Morrowのサーバーは利用者ごとに10分あたり10回で断る（429。`src/lib/places/limit.ts`。#1869）
- 公式は Text の `locationRestriction` を「categorical queries only」としていて、店名の検索でエラーになるか無視されるかは記載が無い。無視されても半径外はこちらで落とす

### 規約上の扱い

- 結果はGoogle以外の地図に出さない（地図は Maps JavaScript API）。地図を出せない回の一覧だけの表示は可
- 結果は保存・キャッシュしない（サーバーの控えは持たない。カードを出している間はiOSの画面の控えも取らせない）。保存してよいのは place ID だけ
- カードに `Google Maps` の表示（`translate="no"`）、応答の `attributions`、「Google Maps/Google Earth追加利用規約」とGoogleのプライバシーポリシーへのリンクを出す

### 鍵の制限と上限（Google Cloudの画面で人が設定）

| 鍵 | 呼び出し元の制限 | APIの制限 | 1日の上限 |
|---|---|---|---|
| `GOOGLE_PLACES_API_KEY` | IPアドレス（VPSのIPv4。公開のIPv6は無い） | Places API (New) | SearchNearby・SearchText を各32回 |
| `GOOGLE_MAPS_BROWSER_KEY` | ウェブサイト（`https://aide-bot.gucchii.com/*`） | Maps JavaScript API | 地図の読み込み322回 |

上限は無料枠÷31の切り捨て（リセットは太平洋時間の0時）。あわせて請求先アカウントに予算アラートを作る（アラートは利用を止めないので、止めるのは上限の方）。

