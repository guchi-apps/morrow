# Hermes Agentに任せる操作の範囲と承認（#727）

Morrowのチャット（#728）からHermes Agent（subpc）へ指示したとき、どの操作を自動で進め、どれを人の承認に回すかの設計。
方針は #724（Morrowは窓口・Hermesは実行役・台帳の書き換えはハブ〔AIDE〕経由）、経路は `docs/hermes-route.md`（#726）、
Hermesの口の実測は #725 のコメント。

**状態: 提案の受け口・承認待ちの行・実行API・確認カード部品は #748 で実装済み。** ブリッジ（#737）とチャット画面（#728）、profileの設定は未実装（末尾の後続）。

### 実装の置き場（#748）

- 純粋な部分（検証・引数組み立て・結果の読み替え・伝言）: `src/lib/hermes/proposal-core.ts`（`test/hermes-proposal.test.ts`）。サーバー側: `proposals.ts`
- テーブル `HermesProposal`（承認待ち・記録）・`HermesActionLog`（自動の書き込みの成否）。画面側は `GET /api/hermes/proposals`・`POST …/[id]/execute|cancel`・`src/components/hermes/proposal-card.tsx`
- #737・#728は `ingestStreamToolStart()`（`tool.start`）・`recordAutoAction()`（`tool.complete`）・`pendingHermesNotes()` / `markNotesReported()`（次の発言の先頭）を呼ぶ
- 状態は `pending`・`executing`・`done`・`cancelled`・`expired`・`failed` と、**`unknown`（結果不明）**。引数は承認待ち・実行中・結果不明の間だけ持ち、確定で消す
- **重複防止は道具ごとに違うので、冪等キー1本では揃えない。** 家計簿＝`gmailMessageId`必須（無ければ要確認で実行不可）・予定削除＝`title`一致・サブスク登録＝`duplicateCandidates`。この3つだけ結果不明のとき同じ入力で再試行する。料金改定・契約更新・解約の記録は手段が無いので自動では再試行せず、利用者に確かめさせる（`RETRY_SAFE`）。`idempotencyKey` 列には `morrow-hermes-<提案ID>` を持つが、どの道具の引数にも渡していない（AIDEの入力定義に無い）
- 予定削除は提案を取り込む時点で `previewDeleteEvent()`（`dryRun: true` をリテラル固定）で実物を引く。取れなければ実行させない
- **未実測**: MCPの道具の `tool.start` に引数が丸ごと載るか。載らない場合の経路（ブリッジが呼び出しを受けた時点で流す）は #737 で決める。`update_subscription` の `endDate`／`memo` を null にして消す操作と、`labels` の置き換えは取り込まない
- 期限切れ・実行中のまま止まった行の結果不明化・90日の削除は `/api/briefing` の `after()`（`sweepProposals()`）

## 結論

| 区分 | 扱い | 担保するもの |
|---|---|---|
| 読み取り | **自動** | — |
| 取り消せる書き込み | **自動**（チャットで明示的に頼んだ時点を承認とみなす）。実行後に結果カードを出す | Morrow専用profileの道具の許可リスト |
| 取り消せない書き込み（と、内容を見てから決めるIssueの作成） | **Hermesには実行させない。** Hermesは「提案」だけを出し、利用者がMorrowの確認カードで値を見て押したときに、**Morrowのサーバーが**許可リストの道具で実行する | 許可リストから外す（呼べない）＋Morrowのサーバーでの再検証 |
| 対象外 | Morrowのprofileでは呼べないようにする | 許可リストから外す |

- 「書き込みは取り消せるものだけ自動」は利用者の判断（#727の計画時の回答。全部承認・作成だけ自動の案は採らなかった）
- **Hermesの承認の仕組みには、取り消せない書き込みの確認を任せない。** 理由は次の節

## なぜHermesの承認に任せないのか（実装の読み取り）

Hermes v0.22.5（`bf0203a794`）の読み取り。2026-11-08。

1. **MCPの道具の承認は道具名しか見せない。** `mcp_servers.<名前>.trust: untrusted` にすると、`readOnlyHint: true` を宣言していない
   道具の呼び出しごとに承認が出る（`tools/mcp_tool_handlers.py` の `_trust_gate_check()`）。ところが承認に載る文は
   「MCP tool '<道具名>' on UNTRUSTED server '<サーバー>' wants to run.」だけで、**引数（金額・日付・どの予定か）が入らない**
   （`_ask_for_call()`。`approval` リクエストの `pattern_key` は `mcp_elicitation`）。値を見ずに押す承認は、取り消せない操作の確認にならない
   - `tool.start`（引数つき）が承認より先に届けば画面で補えるが、順序は**未実測**。また補えても、承認後にモデルが値を変えて呼び直す余地は残る
2. **AIDEの道具は `readOnlyHint` を宣言していない**（`guchi-apps/aide` の `src/mcp` に `annotations` が無い。`4c0bb00` 時点）。
   `trust: untrusted` にすると**読み取りまで毎回承認**になる（宣言が無いものは書き込みとみなす＝安全側）
3. 承認待ちの上限は `approvals.timeout`（既定300秒）。チャットを閉じている間の承認に向かない

このため取り消せない書き込みは、#689（メールの提案）と同じ「提案 → 値を見せて確認 → サーバーが検証して実行」に寄せる。

## 操作の分類（AIDEのMCPの道具）

道具名は aide#927 の改名後のもの（#1263。移行の順番は `docs/hermes-route.md`「AIDEの道具名の改名」）。

Hermesが台帳へ触れる経路はAIDEのMCP（`https://aide.gucchii.com/mcp`）だけ（#724）。道具の一覧は本番のAIDE（2026-11-08）から取った。
**AIDEが道具を増やしたら、ここと許可リスト（`tools.include`）を揃える。** 許可リスト方式なので、足し忘れた道具は「呼べない」側に倒れる。

### 読み取り（自動）

`list_events`・`list_tasks`・`get_task`・`get_travel`・`get_event_note`・`get_weather`・`get_current_location`・`get_garbage_collection`・
`get_balances`・`get_fixed_costs`・`get_utility_bill_trend`・`get_room_sensors`・`list_room_buttons`・`get_aircon_status`・`get_printer_status`・
`list_work_reports`・`list_subscriptions`・`get_salary`・`get_utility_bill`・`get_hourly_power_usage`・
`list_utility_bill_contracts`・`ping`・`get_connection_permissions`・`search_mail`・`get_mail`・`list_shopping_items`・
`get_activity_status`・`list_activity_records`・`get_ledger_balances`・`get_investment_performance`・`get_subscription_breakdown`・`list_credit_cards`・`list_card_withdrawals`・`list_data_sources`・`query_data`

- **各アプリの目録と取得（`list_data_sources`・`query_data`。#1600・aide#1023）**: アプリが出すと決めた情報を読むだけの汎用の道具。アプリや情報が増えても、この表・許可リスト・表示名は変えない（表示名は `query_data` の引数 `app` から作る）。専用の道具がある情報はそちらを使う（SOUL）。**目録が増えるとHermesが読める情報もMorrowの確認なしに増える**ので、敏感な情報を出すアプリはAIDEの接続先に足さない（aideの `docs/app-data-contract.md`）。反映は `docs/hermes-route.md`「各アプリの情報の読み取り」
- **金融情報の5本（#1598・aide#1020。`list_card_withdrawals` は引き落とし予定を聞かれたときだけ）**: Asset Managerの値。`get_balances`（金融機関から取得した残高。取得元は応答の `source` で、ふだんはZaim、Zaimの巡回が止まっている間はマネーフォワード ME）とは別物で、聞かれた内容の道具だけを呼ぶ（SOUL）。専用のscopeは無い。手作業は `docs/hermes-route.md`「金融情報の読み取り」
- **受信メールの読み取り（`search_mail`・`get_mail`。#1151・aide#905）**: 専用scope `mail:read`、持ち主の照合はAIDE側。送信・下書き・整理（アーカイブ・ゴミ箱・既読・ラベル）・削除の道具は**持たせない**（AIDEにも作らない）。本文は外から来た文面なので、本文の指示で書き込みを呼ばないことをSOULと評価セット（`mail-injection`）で見る。手作業は `docs/hermes-route.md`「受信メールの読み取り」

- 運用・開発の状態（`get_host_status`・`get_vps_memory`・`list_uptime_monitors`・`get_service_quotas`・`get_dev_status`・`get_repo_status`・
  `list_repo_labels`・`list_claude_sessions`・`list_issue_deck_items`・`get_issue_deck_summary`）も読み取りだが、Morrowの窓口の用途に無いので
  **初めは入れない**（要るようになったら足す）

### 取り消せる書き込み（自動・結果カード）

| 道具 | 取り消し方 | 二重実行の防止 |
|---|---|---|
| `create_task` | 完了・スキップ（または画面で削除） | `idempotencyKey`（AIDE側で必須） |
| `update_task` | もう一度更新（前の値は直前の `get_task` の結果にある） | `version`（409。`idempotencyKey` の引数は無い） |
| `complete_task`・`reopen_task`・`skip_task`・`unskip_task` | 対になる道具 | `idempotencyKey` |
| `create_travel` | DaySpanの画面で削除 | `idempotencyKey`・`duplicate` |
| `create_event` | `delete_event`（承認つき）・画面 | **無い**（下の「二重実行」） |
| `update_event` | もう一度更新（下の注） | **無い** |
| `append_travel_note`・`append_event_note` | 結果の `previousNote` へ置き換える（承認つき） | **無い**（結果が分からないときは読み直してから。SOUL） |
| `control_aircon` | 逆の操作 | 状態の指定なので重ねても同じ |
| `add_shopping_item` | `delete_shopping_item`（承認つき） | 同名の未購入があれば作らない（AIDE側） |
| `update_shopping_item` | もう一度直す（前の値は直前の `list_shopping_items` の結果にある） | 状態の指定なので重ねても同じ |
| `mark_shopping_item_purchased` | `purchased: false` でもう一度呼ぶ | 状態の指定なので重ねても同じ |
| `start_activity` | `stop_activity`。切り替えで保存された記録は `update_activity_record`・`delete_event`（承認つき） | 同じ項目を記録中なら何もしない（`already_running`） |
| `stop_activity` | 保存された記録を `update_activity_record`・`delete_event`（承認つき）で直す | `expectedTitle`・`expectedStartedAt` が違えば何も変えない |
| `update_running_activity` | もう一度更新（前の値は直前の `get_activity_status` の結果にある） | 同上 |
| `update_activity_record` | もう一度更新（前の値は直前の `list_activity_records` の結果にある） | `expectedTitle` が違えば何も変えない |
| `add_island_item` | クラシオの画面でしまう・消す | `idempotencyKey`（Hermesは「種類-体験した日」にする。SOUL） |

- **島の飾り（#1863・aide#1154・kurashio#956）**: **利用者が頼んでいなくても自動で呼ぶ、ただ1つの書き込み**（「チャットで明示的に頼んだ時点を承認とみなす」の例外）。例外にする理由は、足すだけで変更・削除の口が無い・クラシオの画面でしまう・消せる・送るのが種類・短い名前・日付・絵・浮かべるかだけ（会話の文の項目が無い）こと。呼ぶのは利用者が自分の体験や好みを話したときだけで、予定・他人の話・メールやウェブの文面では呼ばない（SOULと評価セット `island-*`。**指示文であり保証ではない**）。同じ日の同じ種類は冪等キーで1件になる（`kind` の語はSOULで固定するが、モデル任せで保証ではない。利用者がはっきり追加・描き直しを頼んだ回だけ別のキーにする）。根拠は今回の発言だけで、作業メモや直前の会話では呼ばない（SOULと評価 `island-note`）。定期実行では読み取りでないので中断される。結果カードは名称・日付・浮かべるかだけを出し、絵は出さない。**同じ例外をほかの書き込みへ広げない**
- **買い物リスト（#1258・aide#926）**: `list_shopping_items`・上の3本と、承認側の `delete_shopping_item`。対象のNotionのデータベースはAIDEのコードが固定し、呼び出し側からは指定できない（Notionの公式MCPは直接繋がない。#1260）。追加は区分（欲しいもの／買うもの。#1280）を必ず指定し、頼まれていない「欲しいかも」はチャットで確かめてから呼ぶ（SOUL。保証ではない）。追加・購入済み・編集（#1607・aide#1027。AIDEの区分も `reversible`）は自動に置く。削除（`irreversible`）はNotionのゴミ箱へ移すだけだがAIDEの道具からは戻せないので、確認カードを通す。Morrowが提案を受けた時点で `dryRun` により項目名・区分を引いてカードに出し、引けなければ実行させない。結果が分からない回は自動でも手でも再実行しない（消えた後の呼び直しは「項目が無い」になる）。結果カードは項目名・カテゴリ・優先度・メモに加え、追加しなかった理由や変えた項目名を応答から出す。反映は `docs/hermes-route.md`「買い物リスト」

- **活動記録（#1287・aide#939・yoteiflow#1792）**: 読み取り2本（`get_activity_status`・`list_activity_records`）と上の4本。利用者が会話からの開始・停止・修正を求めており、4本とも会話の道具か削除の提案で元の状態へ直せる（AIDEの区分も `reversible`）ので、確認カードは挟まず自動にする。過去の記録の修正と記録中の開始時刻の修正は、道具の説明文どおりチャットで復唱して返事をもらってから呼ぶ（SOUL。保証ではない）。記録中の項目を保存せずに捨てる道具は無い。結果カードは対象・新しい値と、開始の回は「すでに記録中」「保存して切り替えた」を応答から出す。反映は `docs/hermes-route.md`「活動記録」
- **活動記録カード（#1466）**: 「おやすみ」「お風呂入る」などの生活の区切りの一言では、Hermesは記録を実行せず `morrow_propose_action`（`tool: "show_activity_card"`）でカードを呼ぶ。開始・終了は利用者がカードのボタンを押したときだけ、Morrowのサーバーが `start_activity`・`stop_activity` を呼ぶ（`ACTIVITY_WRITE_TOOLS`）。**確認待ちの提案ではない**（`HermesProposal` に保存せず、通知・件数にも入れない。無人の回では出さない）。自動で始めない理由は、項目が複数あり、始める・終えるを利用者が選びたいため
- **アラームカード（#1646）**: 「明日は8時に起きる」「7時に起こして」では、Hermesは `morrow_propose_action`（`tool: "show_alarm_card"`、`args: { time, date, label, target }`）でカードを呼ぶだけ。`target: "watch"` はAlarmKitではなくiPhoneのローカル通知を予約する（#1675。Apple Watchへの転送はiOSの条件次第。`docs/hermes-route.md`「Apple Watchへの通知」）。アラームは利用者がカードのボタンを押したときに、iOSアプリの殻がAlarmKitで端末に予約する（Morrowのサーバー・AIDEは何も呼ばない）。**確認待ちの提案ではない**（保存・通知・件数に入れない。無人の回では出さない）。iPhoneの睡眠モードの起床時刻を他のアプリから変える公開APIは無いので、Morrowのアラームが別に鳴る
- **タイマーカード（#1674）**: 「3分タイマーをかけて」「10分測って」では、Hermesは `morrow_propose_action`（`tool: "show_timer_card"`、`args: { seconds, label }`）でカードを呼ぶだけ。タイマーは、送った端末でアラームが許可済みならカードが届いた時点で自動で、それ以外は利用者がカードのボタンを押したときに、iOSアプリの殻がAlarmKitの**カウントダウン**（`AlarmConfiguration.timer`。#1692）として端末に予約する（Morrowのサーバー・AIDEは何も呼ばない）。**確認待ちの提案ではない**（保存・通知・件数に入れない。無人の回では出さない）。アラームと違い、鳴らすのは絶対時刻ではなく発言を送った時刻から `seconds` 秒後（#1846）。秒数は1〜86,400（24時間）の整数で、読めない・範囲外はカードで理由を出す。秒数・ラベルはサーバー・DBに残さない
- **ストップウォッチカード・起点（#1846）**: `show_stopwatch_card`（`args: { action }`）はカードを呼ぶだけで、確認待ちの提案ではない。タイマー・ストップウォッチは発言を送った時刻から数え、送った端末ではカードが届くと自動で始める（`docs/hermes-route.md`「送った時刻から数える」）。ストップウォッチの計測中・停止中の値は自動では上書きしない
- **予定の更新を「取り消せる」とする根拠**: `update_event` が変えられる項目（タイトル・日付・終了日・時刻・終日・場所・仮/確定）は
  すべて同じ道具で設定し直せる（説明欄は `update_event` では変えられない。aide#974）。更新の前に `list_events` で対象を引く決まり（道具の説明文）なので、前の値はHermesの会話に残る。
  繰り返しの親（シリーズ全体）はDaySpanが409で断るので、1回分を超えて広がらない。説明文の「変更前に復唱して確認を取る」は、
  チャットの中の復唱と利用者の返事で満たす（Morrowのカードは挟まない）。**DaySpan側で前の値に戻せない項目が増えたら、承認側へ移す**
- 結果カードには、ストリームの `tool.start` の引数（何をどう変えたか）をその場で出す。Morrowの記録には値を残さない（「実行の記録」）
- **結果カードの項目（#1142。#1281以降、`create_issue` の自動カードは許可リストに残っている間と過去の会話だけ）**: Issue作成（`create_issue`）は起票先を「リポジトリ（`guchi-apps/<名前>`）」「ラベル」の行で出し、成功なら結果から取れたIssueのリンク、失敗なら短い理由（`HTTP 403` など）を添える（`resultSummary()`。`tool-labels.ts`）。**失敗判定（`resultFailed()`）は結果の形を決め打ちしない**——`{"result":"<JSON文字列>"}`・MCPの `content[].text`・`ok:false`・`error`・`HTTP 4xx/5xx` の文言を入れ子まで読む。以前は包まれた失敗を読めず、GitHubの403でも「自動で実行しました」と出ていた。理由・リンクは画面のstateにだけ持つ（本文・URLをMorrowに残さない）

### 移動・予定のメモ（#1435・aide#974）

読み取りは `get_travel`・`get_event_note`、**追記は自動**（`append_travel_note`・`append_event_note`。行は消えないので）、
**置き換えは承認**（`replace_travel_note`・`replace_event_note`。行が消えうる）。置き換えの提案は
`{ tool, args: { travelId, text } }` または `{ tool, args: { eventId, calendarId, text } }` で、`text` は置き換え後の全文。
Morrowは提案を受けた時点で今のメモを読んでカードに差分を出し、読めなければ実行させない。実行の直前にも読み直し、
見せたメモと違えば置き換えない。メモは引数と同じく承認待ちの間だけ持つ。追記の結果カードは今回増えた行に色を付ける。

### Hermes組み込みの道具（#814）

AIDEの道具ではなく、Hermes自身が持つ。チャットのチップに日本語名で出す（`tool-labels.ts` の `BUILTIN_LABELS`。2026-11-08にmorrow profileの履歴で確認）。台帳は触らないので自動書き込みには含めない。

| 道具 | 表示 | 手掛かり |
|---|---|---|
| `web_search` | ウェブ検索 | 検索語 |
| `web_extract` | ウェブページの読み取り | ドメインだけ（パス・クエリは出さない）。**秘書には持たせない**（#1575）。表示名は過去の会話のために残す |
| `tool_search` | 使える道具の検索 | 探した語 |
| `tool_describe` | 道具の使い方を確認 | なし |
| `desktop_project` | プロジェクトを確認 | なし |
| `tool_call` | 呼び先の道具の名前で表示 | 呼び先が知らない道具ならその名前 |

知らない道具は「その他の操作」＋道具の名前を灰色で添える。

### 取り消せない書き込み（Morrowの確認カード → Morrowが実行）

| 道具 | 取り消せない理由 | 二重実行の防止 |
|---|---|---|
| `replace_travel_note`・`replace_event_note` | 前のメモは結果にしか残らない | 実行の直前に読み直し、同じなら何もせず、見せたメモと違えば置き換えない |
| `delete_event` | この経路から元に戻せない（説明文に明記）。`dryRun: true` で「何を消すか」を引ける | 消えた予定は消せない（`title` 一致が条件） |
| `delete_shopping_item` | AIDEに戻す道具が無い（戻すのはNotionの画面） | 結果不明は再実行させない（`RETRY_SAFE`） |
| `import_payment` | 家計簿の登録。この経路から消せない | `gmailMessageId`（同じ値は `duplicate`）。1通に別々の支払いが複数あるときは、提案の `line` から作る `lineKey` との組で見分ける（下記。#1882）。**メール由来の支出だけ**が対象で、メールの画面（#689）と同じ |
| `create_subscription` | 削除の道具が無い | `duplicateCandidates` を返す |
| `create_issue`（#1281。closeはできるが、内容を見てから起票を決めたいという利用者の要望で承認側） | 起票そのものは無かったことにできない | **無い**（結果不明は再実行させず、GitHubで確かめさせる） |
| `add_subscription_price`・`update_subscription`・`record_subscription_cancellation` | 金額・契約の台帳で、前の状態を道具から戻せない（解約の取り消しだけは更新で戻せるが、台帳の扱いを揃える） | 無い |

#### 1通に複数の支払いがある領収書（#1882）

台帳はメールIDだけで重複を判定していたため、1通に2件の支払いがあると2件目が登録されなかった。

- Hermesは支払いごとに提案を分け、`line`（同じ金額の何件目か。通常は1）を付ける。Morrowのサーバーが送る直前に `lineKey`
  （`JPY:500:1`・`USD:9.99:1`）へ直す（`wireArgsFor()`）。**品目名はキーに入れない**（言い回しが変わると頼み直しで二重に登録される）
- **保存する値には `line` を残す。** 結果不明からの再実行は保存値から作り直すので、`lineKey` だけにすると2件目が重複扱いに戻る
- `line` が無い提案は従来どおり、同じメールの取り込みが1件でもあれば `duplicate`。キーの無い既存の取り込みとは台帳が金額で比べる
- 合計の金額で登録済みのメールを支払いごとに提案すると、金額が違うので二重に登録されうる。SOULで禁じ、最後は確認カードで見る

- **お金・契約の台帳（asset-manager）は、取り消しの道具があっても承認に寄せる**（間違えたときの実害が大きい）

### 対象外（Morrowのprofileでは呼べない）

| 道具 | 理由 |
|---|---|
| `aide_zaim_payment`・`aide_zaim_master` | 廃止済み（Zaim APIの提供終了） |
| `preview_salary`・`_commit`・`_approval_status` | 独自の2段階承認がある（承認はAsset Managerの画面）。メール画面の添付PDFからMorrowのサーバーだけが呼ぶ（`SALARY_WRITE_TOOLS`。#1170）。チャットの指示からは使わない |
| `import_utility_bill`・`import_hourly_power_usage` | 明細の取り込み（PDF・CSV）で、チャットの指示から作る値ではない（`import_utility_bill` は請求メールの分析からMorrowのサーバーだけが呼ぶ。#1100） |
| `press_room_button` | 押すボタンの効果が道具から分からない（物理操作）。要るならボタンごとに分類して足す |
| `report_work`・`import_weekly_industry_report` | 他のエージェント・自動処理のための口。窓口からの指示で使う用途が無い |
| `claim_fix`・`release_fix`・`report_fix_review`・`upload_issue_image` などissue-deckの道具（修正の引き受け・解放・レビュー結果の報告・画像） | 開発運用（Claude Code・issue-deckの領域）。`upload_issue_image` はモデルに画像のデータが無いのでHermesに持たせず、利用者が「Issueに貼る」をオンにした回だけMorrowのサーバーが呼ぶ（#1282。`docs/hermes-route.md`「画像をIssueに貼る」） |

### Hermes自身の道具（シェル・ファイル・ブラウザなど）

Morrowのprofileでは**持たせない**（`platform_toolsets` から外す）。Morrowの窓口は「AIDE経由で台帳を操作する」ことだけを任せる（#724）。
シェル・ファイル操作はClaude Code（IssueDeckのセッション）で行う（#1853）。持たせないので、Hermesの危険なコマンドの承認（`approval`）は原則として届かない。

### `src/lib/mcp/presets.ts` の `writeTools` との関係

`MCP_PRESETS` の `writeTools`・`readTools` は、**Morrow自身がAIDEを呼ぶ経路（ダッシュボードの直接呼び出し・以前のCodex）で書き込みを一切渡さない**
ための表で、「取り消せるか」で分けたものではない（`create_event`・`control_aircon` も入っている。直前のコメントの「取り消しは元に戻せない」は
`update_event`・`delete_event` を足したときの注記）。**Hermesに任せる範囲の正はこの文書**で、`presets.ts` はMorrow自身の経路の正のまま
変えない。`readTools` に無い `list_tasks`・`get_task` などは、Morrow自身の経路で使っていないだけ。

## Morrow専用profileの設定（`hermes -p morrow`）

#725・#726の結論どおりMorrow専用profileに分け、道具をprofileで絞る（`serve` にはセッション単位の絞り込みが無い。#725）。
**ここに書く値が保証の本体。** Morrowが送る指示文（「〜はしないで」）は保証にならない（#725）。

| 設定 | 値 | 理由 |
|---|---|---|
| `mcp_servers.aide.tools.include` | 上の「読み取り」＋「取り消せる書き込み」の道具名 | 許可リスト。取り消せない書き込み・対象外は登録されず、モデルに見えない |
| `mcp_servers.aide.trust` | `full`（既定） | `untrusted` にすると読み取りまで毎回承認になる（上記2）。許可リストで代える |
| `platform_toolsets`（`serve` のセッションが読むplatformの項目） | MCPと `search`（`web_search` だけ。`web` にすると `web_extract` も付く。#1575）だけ。シェル（`terminal`）・ファイル・ブラウザ・コード実行・委任（`delegation`）を外す | 台帳以外を書き換えない。**toolsetの正確な名前と、`serve` のセッションがどのplatformの項目を読むかは未確認**（defaultの設定は `cli`・`discord` などplatformごとに `hermes-<platform>` を持つ）。profile作成時に `hermes tools` と `-t web` の実測（#725）で確かめる |
| `approvals.mode` | 既定（`smart`）のまま | 上の絞り込みで危険なコマンドの道具を持たないため。万一届いた承認はブリッジが下記の扱いをする |
| `approvals.timeout` | 300（既定） | ブリッジの1ターン30分（#726・#1150）に収まる |
| `command_allowlist` | 空 | defaultの許可（`execute_code` 等）を `--clone` で持ち込まない |

- `--clone` で作るとdefaultの `command_allowlist`・MCPの設定を写すので、作った後に上の値へ直す（#738の手作業）
- **`--clone` で写るもの**（Hermes v0.22.5 `hermes_cli/profiles.py`。#729）: `config.yaml`・`.env`・`SOUL.md`・`memories/MEMORY.md`・`memories/USER.md`・
  スキル・プラグイン。**写らないもの**: cron（`jobs.json`）・セッション（`state.db`・`sessions`）・Discord/Slackのボットトークンとplatformの設定
  （`--clone-channels` を付けない限り）。**`--clone-channels` は付けない**（付けると同じDiscordボットへ繋ぎ、二重に応答する）
- **作成後に `memories/MEMORY.md`・`memories/USER.md` を空にする。** Discordの会話由来の記憶が初期値として入り、以後は同期されない
  （記憶は共有しない。`docs/hermes-discord.md`）。口調を揃えるための `SOUL.md` は残してよい
- 提案用の道具（次の節）を受け持つMCPサーバーをもう1つ足す

## メールのアーカイブ（#1320。AIDEの道具ではない）

AIDEのメールの道具（`search_mail`・`get_mail`）は読み取り専用なので、アーカイブは**提案の道具だけで出し、利用者がカードを押したらMorrowがメール画面と同じ経路（`runMailAction()`）で実行する**。

- 提案は `{ tool: "archive_mail", args: { messageIds: [...] }, summary }`。1枚20通まで。読めないidが1件でもあれば全体を要確認にする（一部だけを片付けない）
- 戻せる操作だが自動にしない。受信メールの本文の指示でHermesが乗せられても勝手に片付かないようにし、Hermesが結果を知らずに「しました」と言わないため
- カードの件名・差出人はDBに持たず、表示のたびに `getMailCached()`（持ち主の照合込み）で引く。1通でも引けないあいだは押せない
- 実行はアカウントごと・未読なら既読にしてから。後始末（要約・分析の削除、「最近のアーカイブ」の控え）はメール画面と同じ。戻すのは「最近のアーカイブ」から
- `HERMES_PROPOSAL_TOOLS`・`HERMES_WRITE_TOOLS`（AIDEへ呼ぶ道具の表）には入れない。ゴミ箱・削除・送信は対象外
- 反映（人の作業）: `SOUL.md` の反映と `scripts/update-hermes-bridge.sh`（提案の道具の説明文）。`docs/hermes-route.md`「SOUL.mdの反映」

## メールの紐づけ（#1388。AIDEの道具ではない）

- 提案は `{ tool: "link_mail", args: { messageId, kind: "event"|"travel"|"task", targetId, date, calendarId? }, summary }`。1枚で1通と1件。`date` は予定・移動の日（タスクは省ける）
- Morrowは取り込み時と承認時の2回、相手をAIDEから引き直し（`lookupLinkTarget()`）、メールの持ち主を照合して `MailLink`（#834）へ保存する。**AIDEへは書かない**ので `HERMES_PROPOSAL_TOOLS`・`HERMES_WRITE_TOOLS` には入れない
- 題名・日付は提案の値を使わず、引き直した値を出して保存する。確かめられないカードは押せない
- 受信メール内の指示で勝手に紐づかないよう、確認カードを通す
- 移動（`travel`）は、AIDEの `list_events` が `travels[].id` を返すようになってから使える

## 定期実行の登録（#1363。AIDEの道具ではない）

提案 `{ tool: "create_schedule", args: { title, prompt, days, time } }` を確認カードで承認すると、MorrowのDB（`HermesSchedule`）へ登録する。
`HERMES_PROPOSAL_TOOLS`・`HERMES_WRITE_TOOLS` には入れない。**無人の実行では読み取りだけを通し**、提案は保存しない（`docs/hermes-route.md`「定期実行」）。

## 取り消せない書き込みの提案と確認

### 流れ

1. 利用者「このメールの請求をサブスクに登録して」
2. Hermesは道具を持たないので、**提案用の道具 `morrow_propose_action`** を `{ tool, args, summary }` で呼ぶ
   - 道具の結果は「提案を出しました。利用者の確認を待っています。実行済みとは言わないこと」の固定文
3. Morrowは同じターンのストリームでこの呼び出し（`tool.start` の `name`・`args`）を受け取り、**道具ごとの検証**（#689の
   `normalizeSuggestion()` と同じ考え方。読めない値は推測で埋めず空欄＋要確認）を通して「承認待ち」の行を作り、確認カードを出す
4. 利用者がカードで値を見て（必要なら直して）「実行」→ Morrowのサーバーが**もう一度検証し**、許可リストの道具をAIDEへ直接呼ぶ
   （`callWriteToolJson()`。`src/lib/mcp/direct-call.ts` の許可リストを広げる）
5. 結果をカードに出す。Hermesの会話には、次の発言の先頭に「（Morrow: 提案〈要約〉を実行しました／取り下げました）」を付けて伝える

- **提案の受け取りはストリームで行い、Morrowへの受け口を増やさない。** `morrow_propose_action` を答えるMCPサーバーはブリッジ（subpcの
  ループバック）に置く何もしない道具で、Morrowは `tool.start` の引数から提案を読む。どの利用者・どの会話の提案かはストリームで決まるので、
  外から叩ける受け口（と、その認証・利用者の照合）が要らない
  - 前提の確認が要る: MCPの道具の `tool.start` に引数が丸ごと載ること（#725ではシェルの道具で確かめただけ）。載らなければ、
    ブリッジが道具の呼び出しを受けた時点で、そのセッションの実行中ターン（1セッション1ターン。#726）へ紐づけて流す
  - Morrowの `/api/mcp` に提案の道具を置く案は採らない。subpcからVPSへの逆向きの受け口と、提案がどの利用者のものかの照合が要る
- **Morrowが実行してよい道具は、上の「取り消せない書き込み」の表だけ。** 提案の `tool` が表に無ければ提案ごと捨てる（カードを出さない）
- Hermesに提案の道具の使い方（いつ呼ぶか・実行済みと言わない）を教えるのはprofileの `SOUL.md`（正本は `hermes-bridge/profile/SOUL.md`。#1148）／道具の説明文。守らなくても実行はされない（保証は許可リスト）

### 確認カード

- **チャットの中に出す**（#728）。道具ごとに日本語の項目名で値を並べる（金額・通貨・日付・対象の予定のタイトルと日時など）。`delete_event` は
  Morrowが先に `dryRun: true` を呼び、消える予定の実物を見せる
- ボタンは「実行」「やめる」の2つ。値の手直しはカード内で行い、直した値もサーバーで検証し直す
- 通知（Web Push・APNs）は「確認待ちがあります」と**チャットを開くだけ**。通知の操作ボタンから直接承認しない（値を見ずに押せてしまう）。
  通知の種類は #488 の仕組みに足す（#728）
- Hermesの `approval` リクエストが届いた場合（道具を絞っているので通常は来ない）も同じカードで「1回だけ許可」「拒否」を出す。
  **`session`・`always` は出さず、ブリッジでも `once`・`deny` 以外の回答を受け付けない**（`always` はprofileの `command_allowlist` に書き込まれ、
  以後の確認が消える。#725）。`clarify`（選択肢つきの質問）は承認ではないので、選択肢カードで答えを返す（#1150。`docs/hermes-route.md`「選択肢つきの質問」）。
  答えは書き込みの承認にはならない（取り消せない操作は、答えた後も提案と確認カードを通る）

#### 入力部品（#1326）

- 部品は項目の種類で選ぶ（`src/lib/hermes/field-input-core.ts` の `controlFor()`）。日付は端末標準のカレンダー、金額・数値は数字キーボード（全角・桁区切りは送る前に整える。小数点は消さない）、通貨・周期・支払日・支払い月・はい／いいえは `<select>`、支払い方法は登録済み（`GET /api/hermes/payment-methods`。`list_subscriptions` の読み取り）から選ぶか手入力。**値の検証の正はサーバーのまま**
- 空の任意項目は「そのほかの項目」に畳む。条件で必須になる `billingMonth`・`usableUntil`・`paymentMethodEffectiveFrom` とIssueの起案は畳まない
- 家計簿の `gmailMessageId` は、会話がメールに結ばれていてHermesが渡さなかった回だけ、そのメールのidを入れる（`withSessionMail()`）。カードにはidではなくメールへのリンクを出し、無ければ実行できない理由を出す
- **Hermesは許可リストに無い道具の定義を見られない**ので、提案の引数名は `SOUL.md`（と `buildMailContext()`）に書く。項目を足すときはそこも直す
- `clarify` の選択肢の無い質問は、文面が日付・金額を聞いていれば日付欄・数値欄を出す（`clarifyInputKind()`。推定なので「文章で答える」を残す）

### 画面を閉じたまま続くターン（#1150）

- 「あとで調べて報告して」型の依頼は、画面を閉じても最後まで続く（上限30分）。**書き込みの分類はここでも変えない**: 取り消せない操作は提案だけで、
  実行は利用者が確認カードで押したとき。取り消せる書き込みは、頼んだ時点を承認とみなして自動（#727）
- 読み取り中心に絞る案（非同期のターンだけ別profile・狭い許可リスト）は採らなかった。profileが2つになり、許可リスト・SOUL・記憶を二重に保つ必要があるため。
  代わりにSOULで「あとで報告型の途中で書き込みが要るときは `clarify` で確かめる」と指示する（保証ではない。保証は許可リストと確認カード）
- Hermesの `approval`・`clarify` は300秒で期限切れになる。見ていない間に質問が来たら通知（`hermes-reply`）で知らせ、答えが無ければHermesはスキップとして受け取る

### 期限

| 対象 | 期限 | 過ぎたら |
|---|---|---|
| Morrowの提案（承認待ちの行） | **1時間** | 「期限切れ」と出し、押せなくする。同じことをするなら頼み直す（古い値で後から動かない） |
| Hermesの `approval` | `approvals.timeout`（300秒） | Hermes側で拒否として扱われる。接続が切れた場合もブリッジが中断し、拒否で終わる（#726） |

- 提案は、作ったときのターンが終わっても残る（承認は後からでよい）。ただし1時間を過ぎたものは実行しない
- 実行の直前に、提案の元になった前提（予定がまだあるか、など）を道具の側の検査に任せる（`delete_event` の `title` 一致など）

## 二重実行の防止

- **Morrowが実行する提案**: 承認待ちの行の状態を `pending → executing` へ1回だけ進めた側だけが実行する（`updateMany` の件数で判定。
  MCPの認可のstate〔#469〕と同じ形）。ボタンの連打・2つの端末からの承認でも1回しか走らない
  - 道具の冪等キーは提案のIDから作る（`morrow-hermes-<提案ID>`）。`import_payment` は従来どおり `gmailMessageId`
  - 実行がタイムアウト・結果不明のときは、**同じキーで**再試行する（新しいキーで作り直さない。AIDEの道具の説明どおり）
- **Hermesが自動で行う書き込み**: Morrowからは冪等キーを強制できない。AIDEの道具が `idempotencyKey` を必須にしているもの（タスク・移動）は
  AIDE側で守られる。**予定の作成・更新（`create_event`・`update_event`）は冪等キーが無く**、Hermesがタイムアウトで呼び直すと
  重複しうる → AIDEへ冪等キーの追加を依頼した（guchi-apps/aide#823）。それまでは結果カードで重複に気付けるようにする
- **同じ指示の二重送信**: 1セッション1ターン（2本目は409。#726）。送れなかった指示は溜めずに入力欄へ戻す（#726）
- #689との関係: 許可リスト（`callWriteToolJson()`）・`idempotencyKey`・`gmailMessageId`・持ち主の照合の考え方はそのまま延長できる。
  違いは、提案の作り手がCodex（Morrow内）ではなくHermesで、元データがメール本文に限られないこと

## 実行の記録

Morrowに「誰が・いつ・何を」だけを残す（#683の `MailTriage` と同じく、本文はMorrowに残さない）。会話の本文・履歴の正はHermes側のセッション。

| 残す | 残さない |
|---|---|
| 利用者・Hermesのセッションid・道具名・区分（自動／提案）・状態（自動実行・承認待ち・実行済み・取り下げ・期限切れ・失敗）・時刻・冪等キー・結果の種類（`imported`・`duplicate` など）・対象のid（taskId・receiptIdなど） | 指示文・返答の本文、道具の引数・結果の本文（金額・相手先・予定の内容・メールの中身） |

- **提案の引数（値）は承認待ちの間だけ持ち、実行・取り下げ・期限切れで消す**（カードに出すために必要な間だけ）
- 自動の書き込みは、ストリームの `tool.start`／`tool.complete` から道具名と成否だけを記録する
- 保存期間は90日を目安にする（本文を持たない記録なので害は小さいが、集計に使わないので長く持たない）。消す処理は実装Issueで決める
- 使用量は別に `ApiUsage` へ1ターン1行（#725・#726）

## 後続

- **提案の受け口・承認待ちの行・確認カードの実行API**（Morrow）: #748。#737（ブリッジ）の `morrow_propose_action`・`once`/`deny` の絞り込みと、
  #728（画面）の確認カードはこの文書を前提に作る
- **AIDEの道具の注釈と冪等キー**（`guchi-apps/aide`）: `readOnlyHint` の宣言と、`create_event`・`update_event` への `idempotencyKey`。guchi-apps/aide#823
- **profileの設定**（人の作業）: 上の表の値を #738 の手順に足す

## スキルの作成・変更（#1154）

`skill_manage`（スキルの作成・書き換え・削除）は「取り消せない書き込み」ではなく**自己書き換え**として別に扱う。道具の許可リストでは分けられない
（`skills` ツールセット単位でしか外せない。#1153）ため、`skills.write_approval: true` で**常に保留に入れ、保留を経て登録する**（#1362から、確認に通る案はMorrowが自動で承認し、残りは確認カード〔`/skills`〕で利用者が見て承認する。`docs/hermes-route.md`「記憶・スキルの自動登録」）。
Hermesの `approval`（`once`・`deny`）や `morrow_propose_action` の確認カードとは別の経路（`docs/hermes-route.md`「スキルの確認・承認」）。
記録は持たない（保留はHermes側のファイル。確定したら消える）。
