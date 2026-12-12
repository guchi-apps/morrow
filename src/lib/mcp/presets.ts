/**
 * 接続画面に並べる既定の接続先（#46）。
 *
 * **ここへ足してよいのは「公式のリモートMCPサーバーが公開されているもの」だけ。**
 * 公開されていないサービス（Googleカレンダー・Gmailなど）は、Claudeアプリのコネクタが
 * Anthropic製品側の機能で、Messages APIから叩けるURLが存在しない。その手の接続先は
 * AIDE（`guchi-apps/aide`）側にコネクタとMCPツールを足し、AIDEの1接続にまとめる
 * ——AIDEの「公式MCPと重複するツールをMCP層に出さない」方針と表裏になっている。
 */

export type McpPreset = {
  /**
   * `slug` としてそのまま使う。英小文字・数字・ハイフンのみ。Codexの `-c mcp_servers.<slug>` の
   * キー（TOMLのベアキー）にもなる（#131）。
   */
  id: string;
  label: string;
  url: string;
  /** 画面に出す一行の説明。何が引けるようになるかを書く。 */
  description: string;
  /**
   * この接続で秘書に**聞けること**（#167）。設定の画面の接続の行に並べる。
   *
   * 「部屋の温度は取れているのに、天気を聞くと場所を聞き返される」——何が連携できていて
   * 何ができていないのかが画面から分からない、というのがこの一覧を足した理由。
   *
   * **手で保つ一覧で、接続先の道具そのものではない。** 接続先が道具を増減しても自動では
   * 追随しないので、繋ぎ先を触ったときはここも見直す。
   */
  provides: string[];
  /**
   * この接続では**まだ取れないもの**（#167）。空なら画面に出さない。
   *
   * 取れないことを黙っていると、繋いだのに答えられない理由がアプリ側の不具合に見える。
   */
  missing: string[];
  /**
   * この接続先が持つ、**書き込みを伴う道具**の名前（#78）。
   *
   * 既定ではこれらを秘書へ渡さない。絞り込みは**ここに挙げた名前を名指しで止める形**
   * （Codexの `disabled_tools`。#131）なので、
   * **挙げ漏らした道具はそのまま渡る。**
   * 接続先が書き込みの道具を増やしたら、ここへ足すまで絞り込みは効かない。
   *
   * 逆向き（取得系だけを名指しで許す）にしないのは、接続先が取得系を1つ足すたびに
   * こちらを直すまでその道具が使えなくなるため。**取りこぼしても壊れない側**へ倒してある。
   */
  writeTools: string[];
  /**
   * この接続先の**読み取り専用の道具**の許可リスト（#366）。設定すると、書き込みを渡さない回は
   * `writeTools` の名指しではなく**ここに挙げた道具だけ**を渡す（Codexの `enabled_tools`）。
   *
   * 名指しで止める形（`writeTools`）は、接続先が状態を変える道具を足したとき、こちらへ足し忘れる
   * とそのまま渡ってしまう。許可リストなら**未分類の道具は既定で見えない**。代わりに、接続先が
   * 読み取りの道具を足しても、ここへ足すまでは使えない（取りこぼしても壊れない側）。
   * 未設定（undefined）の接続先は従来どおり名指しだけで止める。
   */
  readTools?: string[];
  /**
   * 認可のときに求めるOAuthのscope（#788）。接続先が道具ごとに権限を分けている場合に要る。
   *
   * AIDEは `tasks:write` などを付与していないトークンでは該当の道具を断る（`requiredScopes`）。
   * 求めずに繋ぐとscopeが空のトークンになり、メールの提案の「タスクを作る」（`create_task`）が
   * 必ず失敗していた。AIDEのまとめた権限 `assistant`（#1599・aide#1022）を求め、そこに含まれない
   * 敏感な読み取り・取り消せない操作の権限は、**Morrowのサーバーが実際に呼ぶ道具の分だけ**を個別に挙げる。
   * scopeはトークンの更新では変わらないので、個別のscopeを足したら利用者の繋ぎ直しが要る
   * （`assistant` に含まれる権限はAIDE側の一覧に足されれば、繋ぎ直さずに効く）。
   */
  scopes?: string[];
};

export const MCP_PRESETS: McpPreset[] = [
  {
    id: "aide",
    label: "AIDE",
    url: "https://aide.gucchii.com/mcp",
    // `assistant` はタスク・移動・買い物リスト・活動記録の読み書きと、勤務記録・勤務の報告・光熱費の読み取りを含む
    // （一覧の正はAIDEの `ASSISTANT_INCLUDED_SCOPES`。`docs/external-tool-contracts.md`）。
    // 含まれないので個別に挙げるもの: 電気・ガスの請求の登録（`kurashio-bills:write`。#1100）と、
    // 給与明細PDFの取り込み（`salary-agent:read`・`salary-agent:write`。#1170）。
    scopes: ["assistant", "kurashio-bills:write", "salary-agent:read", "salary-agent:write"],
    description: "資産と固定費・部屋の状態・VPS・DeskMini・Mac miniの稼働・今日の見通し・開発状況",
    provides: [
      "いまの室温・湿度・CO2（get_room_sensors）とエアコンの運転状態（get_aircon_status）",
      // aide#373で `aide_daily_briefing` を畳み、予定は `list_events`、天気はこちらへ分けた。
      "今日と明日の天気予報（get_weather）。自宅の地域のもの",
      // Googleカレンダーへは直接繋がない。DaySpanが統合したものをAIDEが読む（aide#173）。
      "予定と空いている時間帯（list_events）。今日から最大14日ぶんで、Googleカレンダーの予定に" +
        "Notionのタスク・日付リマインド・移動が混ざったもの",
      "残高・保有銘柄（get_balances。Zaimの残高）と、固定費・引き落とし予定（get_fixed_costs）",
      // asset-manager#1960 → aide#1020。家計簿（Asset Manager）の正本の値。
      "家計簿の口座ごとの残高（get_ledger_balances）と、投資資産の損益と増減（get_investment_performance）",
      "定期払いの支払い割合（get_subscription_breakdown）と、クレジットカードと還元率（list_credit_cards）",
      "VPS・DeskMini・Mac miniの稼働（get_host_status）・外形監視（list_uptime_monitors）・AIやGitHub Actionsの残枠（get_service_quotas）",
      "開発状況（get_dev_status）と、リポジトリごとの状況・ラベル（get_repo_status・list_repo_labels）",
      "放置しているClaudeのセッション（list_claude_sessions）",
      // DaySpan（dayspan#550）→ AIDE（aide#243）の順に口が作られ、#185でaide-bot側も配線した。
      "予定の登録（create_event）。GoogleカレンダーへDaySpan経由で1件作成する",
      // aide#493・dayspan#805。対象は list_events が返す id・calendarId で名指しする（#372）。
      "予定の変更（update_event）と取り消し（delete_event）。1回分の予定だけ。取り消しは現在のタイトルの一致が要る",
      // aide#974。予定の説明欄は update_event では書けず、専用の道具を使う（#1435）。
      "移動・予定のメモの読み取り（get_travel・get_event_note）と、追記・置き換え（append_travel_note・replace_event_note など）",
    ],
    missing: [
      "電車の遅延・乗換（交通のコネクタが未実装。guchi-apps/aide#33）",
      "今日・明日より先の天気、自宅以外の地域の天気",
      // 変更・取り消しは#372で追加。繰り返しの元の予定（シリーズ全体）・日をまたぐ予定は対象外。
      "繰り返し予定のシリーズ全体・日をまたぐ予定の変更・取り消し（DaySpan から直す）",
    ],
    // `guchi-apps/aide` のMCP層が出している、あとから取り消せない結果が残る道具。
    // `aide_zaim_payment` は説明文に「この経路から取り消し・修正はできない」と明記されている。
    //
    // **#167で4件足した。** #78の時点では `zaim.ts` / `issue.ts` の2本しか見ておらず、
    // 通知・タスク候補・日次まとめ・支払いの取り込みが**渡ったまま**になっていた。
    // 名指しで止める形なので、**挙げ漏らした道具はそのまま渡る**——AIDE側が道具を足したら
    // ここも足すこと。
    writeTools: [
      "aide_zaim_payment",
      "create_issue",
      "create_notification",
      "create_task_candidate",
      "save_daily_brief",
      "import_payment",
      "create_event",
      // #372。aide#493。取り消しは元に戻せない。
      "update_event",
      "delete_event",
      // #1435。移動・予定のメモ。追記はHermesとメール画面、置き換えは確認の後だけ（`NOTE_WRITE_TOOLS`）。
      "append_travel_note",
      "replace_travel_note",
      "append_event_note",
      "replace_event_note",
      // #366。AIDEの登録簿（catalog.ts）にあるのに挙がっていなかった状態変更の道具。
      // dryRunできるものも、書き込みの道具として同じに扱う。
      "press_room_button",
      "control_aircon",
      "upload_issue_image",
      "create_subscription",
      "add_subscription_price",
      // #748。Hermesの提案を承認したあとだけMorrowのサーバーが呼ぶ（`HERMES_WRITE_TOOLS`）。台帳の更新。
      "update_subscription",
      "record_subscription_cancellation",
      // #910。メールの確定額でカード引き落とし見込みを上書きする（`CARD_WITHDRAWAL_WRITE_TOOLS`）。
      "confirm_card_withdrawal",
      // #1100。電気・ガスの請求をクラシオへ登録する（`UTILITY_BILL_WRITE_TOOLS`）。AIDE側が冪等で、既存の行は書き換えない。
      "import_utility_bill",
      "import_weekly_industry_report",
      // #1170。給与明細の解析（Asset Managerに承認待ちの記録を作る）と保存。メール画面で押したときだけ
      // `SALARY_WRITE_TOOLS` から呼ぶ。承認状態・読み戻し（`_approval_status`・`_lookup`）は読み取りなので挙げない。
      "preview_salary",
      "commit_salary",
      // #1211。追跡番号を既存タスクのメモへ書き足す（`TASK_MEMO_WRITE_TOOLS`）。メール画面で押したときだけ。
      "update_task",
      "complete_task",
      // #1258・#1607。買い物リスト。追加・購入済み・編集はHermesがmorrow profileの許可リストで直接呼ぶ。
      // 削除（`delete_shopping_item`）は許可リストに入れず、確認カードの承認後にMorrowのサーバーが呼ぶ
      // （scopeの `shopping:*` は上の `assistant` に含まれる）。
      "add_shopping_item",
      "mark_shopping_item_purchased",
      "update_shopping_item",
      "delete_shopping_item",
      // #1287・aide#939。YoteiFlowの活動記録の開始・停止・修正。Hermesがmorrow profileの許可リストで呼ぶ。
      // Morrowのサーバーが呼ぶのは、チャットの活動記録カード（#1466）の開始・停止だけ（`ACTIVITY_WRITE_TOOLS`。
      // scope `activity:*` が要る）。
      "start_activity",
      "stop_activity",
      "update_running_activity",
      "update_activity_record",
    ],
    // #366。読み取り・疎通確認だけの道具。AIDEが道具を足しても、ここへ足すまでは
    // 書き込みを渡さない回に見えない。足すときは道具の説明文が「読み取りだけ」と言えるか確かめる。
    readTools: [
      "ping",
      "get_room_sensors",
      "list_room_buttons",
      "get_aircon_status",
      "get_weather",
      "list_events",
      // メールの紐づけ（#834）の候補。固定タスクDBの読み取りだけ
      "list_tasks",
      // #1435。移動・予定のメモを書く直前と、置き換えの確認カードで読む
      "get_travel",
      "get_event_note",
      // #1211。追記の直前に今のメモと版を読む
      "get_task",
      "get_balances",
      "get_fixed_costs",
      // #1598・aide#1020。金融情報の読み取りだけ。Hermesがmorrow profileの許可リストで呼び、Morrowのサーバーは呼ばない
      "get_ledger_balances",
      "get_investment_performance",
      "get_subscription_breakdown",
      "list_credit_cards",
      "get_utility_bill_trend",
      "aide_zaim_master",
      "list_subscriptions",
      // #910。カード引き落とし見込みの読み取りだけ
      "list_card_withdrawals",
      // #1556。仕事の開始を合図にした、出張・年休の申請漏れ（未了の勤務記録）の読み取りだけ
      "list_pending_work_records",
      // #1100。クラシオの電気・ガスの契約候補と保存済みの請求の読み取りだけ
      "list_utility_bill_contracts",
      "get_utility_bill",
      "get_host_status",
      "list_uptime_monitors",
      "get_service_quotas",
      "get_dev_status",
      "get_repo_status",
      "list_repo_labels",
      "list_claude_sessions",
      "get_garbage_collection",
      "get_printer_status",
      // #1258。固定の買い物リストの未購入を読むだけ
      "list_shopping_items",
      // #1600・aide#1023。各アプリの目録と取得の中継。読み取りだけで、Hermesがmorrow profileの許可リストで呼ぶ
      // （scope `data:read` はまとめた権限 `assistant` に含まれる）
      "list_data_sources",
      "query_data",
      // #1287。活動記録の「いま」と過去の記録を読むだけ
      "get_activity_status",
      "list_activity_records",
    ],
  },
  {
    id: "notion",
    label: "Notion",
    url: "https://mcp.notion.com/mcp",
    description: "Notionのページとデータベースの検索・閲覧・編集",
    provides: [
      "Notionのページ・データベースの検索と閲覧",
      "自宅の情報（住まい・暮らしの決まりごと）の取り込み元（#167）",
      // #324。希望の正本はこのDBで、aide-botは別保存しない。提案の指示は suggestionRules()。
      "「いつかやりたいこと」の希望リスト。空き時間（AIDE）と組み合わせた過ごし方の提案（#324）",
    ],
    missing: [],
    // **あえて空にしてある**（#78）。名前が違えばその道具は素通りするだけだが、
    // 逆に接続先が改名した名前を書いたまま残すと、相談のたびに実在しない道具を
    // 名指しすることになる。手元にAPIキーが無く実物で確かめられないため、
    // 確かめられた接続先（AIDE）から埋める。Notionの書き込みはゴミ箱と履歴から戻せる。
    writeTools: [],
  },
];

/** 書き込みを渡さない回に許す読み取りの道具（#366）。許可リストを持たない接続先はundefined。 */
export function readToolsFor(url: string): string[] | undefined {
  return findPreset(url)?.readTools;
}

export function findPreset(url: string): McpPreset | undefined {
  return MCP_PRESETS.find((preset) => preset.url === url);
}

/**
 * その接続先の書き込みの道具を返す（#78）。
 *
 * プリセットに無い接続先（利用者が自分でURLを入れて繋いだもの）では空になる。
 * **空は「書き込みの道具が無い」ではなく「把握していない」**という意味で、設定の画面は
 * そのことをそのまま出す。
 */
export function writeToolsFor(url: string): string[] {
  return findPreset(url)?.writeTools ?? [];
}
