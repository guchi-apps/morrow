/**
 * 通知の種類（#488）。**クライアントからもimportする**ので、Prismaやweb-pushは持ち込まない
 * （DBを引く側は `kinds-server.ts`）。
 *
 * キーは `NotificationLog.kind` と同じ文字列にしてある。オフにした種類のキーを
 * `User.pushDisabledKinds` へカンマ区切りで持つ（空文字＝全部オン）。種類ごとに列を足すと、
 * 種類が増えるたびにマイグレーションが要る。
 */

export const PUSH_KINDS = [
  "scheduled-push",
  "mail-notice",
  "hermes-approval",
  "hermes-skill",
  "hermes-memory",
  "hermes-reply",
  "hermes-schedule",
  "work-apply",
  "quake",
] as const;

export type PushKind = (typeof PUSH_KINDS)[number];

export type PushKindInfo = {
  label: string;
  hint: string;
  when: string;
  /** 見本の通知。本物と同じタイトル・遷移先にして、届き方を確かめられるようにする。 */
  sample: { title: string; body: string; url: string };
};

export const PUSH_KIND_INFO: Record<PushKind, PushKindInfo> = {
  "scheduled-push": {
    label: "定時のお知らせ",
    hint: "ニュースの画面で決めた曜日・時刻に、ニュースの見出しを届けます。",
    when: "ニュースの画面で設定した時刻",
    sample: {
      title: "定時のお知らせ（ニュース）",
      body: "（見本）見出しがここに並びます。",
      url: "/topics",
    },
  },
  // 必要なメールのお知らせ（#683）。オフの間は新着の判定（Codex）も走らせない。
  "mail-notice": {
    label: "必要なメール",
    hint: "新着メールのうち、メールの画面で決めた基準で「必要」と判定したものを知らせます。",
    when: "15分ごとの新着確認と「いま確認」",
    sample: {
      title: "（見本）メールの件名がここに出ます",
      body: "差出人 — 必要と判断した理由がここに並びます。",
      url: "/mail",
    },
  },
  // Hermesの提案の確認待ち（#794）。押すとチャットを開くだけで、通知から直接は承認しない（値を見ずに押せてしまうため）。
  // 返答・質問の知らせは別の種類（`hermes-reply`。#1150）。
  "hermes-approval": {
    label: "チャットの確認待ち",
    hint: "チャットでHermesが出した提案のうち、あなたの確認が要るもの（取り消せない操作）があるときに知らせます。押すとチャットが開きます。",
    when: "Hermesが確認待ちの提案を出したとき",
    sample: {
      title: "確認待ちがあります",
      body: "（見本）チャットを開いて、内容を確かめてください。",
      url: "/chat",
    },
  },
  // Hermesが作ったスキル案の確認待ち（#1154）と自動登録（#1362）。押すとスキルの画面を開くだけで、通知から直接は承認しない。
  "hermes-skill": {
    label: "スキルの登録・確認待ち",
    hint: "Hermesが「次からも使える手順（スキル）」を自動で登録したとき、または登録してよいか確認が要る案を作ったときに知らせます。押すとスキルの画面が開きます。",
    when: "Hermesがスキルを登録した・確認待ちの案を作ったとき",
    sample: {
      title: "スキルの確認待ちがあります",
      body: "（見本）スキルの画面を開いて、内容を確かめてください。",
      url: "/skills",
    },
  },
  // Hermesが作った記憶の案の確認待ち（#1155）と自動登録（#1362）。押すと記憶の画面を開くだけで、通知から直接は承認しない。
  "hermes-memory": {
    label: "記憶の保存・確認待ち",
    hint: "Hermesが「次からも覚えておく」内容を自動で保存したとき、または保存してよいか確認が要る案を作ったときに知らせます。押すと記憶の画面が開きます。",
    when: "Hermesが記憶を保存した・確認待ちの案を作ったとき",
    sample: {
      title: "記憶の確認待ちがあります",
      body: "（見本）記憶の画面を開いて、内容を確かめてください。",
      url: "/memory",
    },
  },
  // 画面を見ていない間に、Hermesのターンが終わった・質問が来た（#1150）。押すとその会話を開くだけ。
  // 本文には返答の中身を載せない（通知はAppleやブラウザの配信サービスを通るため）。
  "hermes-reply": {
    label: "チャットの返答",
    hint: "チャットの画面を閉じている間に、Hermesの返答が届いたとき・Hermesが選択肢で確認したいことがあるときに知らせます。押すとその会話が開きます。",
    when: "画面を閉じている間にHermesの返答・質問が届いたとき",
    sample: {
      title: "Hermesの返答が届きました",
      body: "（見本）チャットを開いて、結果を確かめてください。",
      url: "/chat",
    },
  },
  // 定期実行（#1363）の結果。オフでも実行はされ、結果は会話に残る（止めるのは「定期実行」の画面）。
  "hermes-schedule": {
    label: "定期実行の結果",
    hint: "チャットから登録した定期実行が終わった・失敗したときに知らせます。押すとその会話が開きます。オフでも実行はされます（止めるのは設定の「定期実行」）。",
    when: "定期実行が終わったとき",
    sample: {
      title: "定期実行の結果が届きました",
      body: "（見本）「週末のお出かけ提案」の結果を確かめてください。",
      url: "/schedules",
    },
  },
  // 仕事の開始を合図にした出張・年休の申請漏れの確認（#1556）。見つけたときだけ知らせ、押すとYoteiFlowの申請画面が開く。
  "work-apply": {
    label: "出張・年休の申請漏れ",
    hint: "仕事を始めたとき、YoteiFlowの勤務記録に「事前申請が未チェックの出張・年休」「終わったのに事後登録が未の出張」があれば知らせます。押すと申請の画面が開きます。出張・年休の記録そのものを入れ忘れた場合は見つけられません。AIDEの接続に勤務記録を読む許可が無いと確認できず、通知も届きません（その場合は設定の接続一覧でAIDEを「繋ぎ直す」）。",
    when: "仕事の活動を開始したとき（未申請があるときだけ）",
    sample: {
      title: "出張の申請を確認してください",
      body: "（見本）12/15の出張の事前申請がまだです",
      url: "/pending",
    },
  },
  // 地震の通知（#1703）。寝ている間も保留せず、有効期限は短い（遅れて届いても意味が無い）。押すと地震の画面（強震モニタ）を開く。
  quake: {
    label: "地震",
    hint: "「地震」の画面で選んだ地点（自宅・登録地点・最後の現在地）で震度1以上になりそうなとき（緊急地震速報からの推定）と、気象庁が震度1以上を発表したときに知らせます。推定は実際とずれることがあります。寝ている間も保留せず届きます。",
    when: "緊急地震速報・気象庁の震度情報を受けたとき",
    sample: {
      title: "地震：自宅で震度2くらいの揺れの予測",
      body: "（見本）緊急地震速報からの推定です。実際とずれることがあります。",
      url: "/quake",
    },
  },
};

export function isPushKind(value: unknown): value is PushKind {
  return typeof value === "string" && (PUSH_KINDS as readonly string[]).includes(value);
}

/** 保存された文字列を、オフの種類の集合へ。知らない名前は捨てる（書き換えられた値で壊れない）。 */
export function parseDisabledKinds(stored: string | null | undefined): Set<PushKind> {
  const result = new Set<PushKind>();
  for (const part of (stored ?? "").split(",")) {
    const key = part.trim();
    if (isPushKind(key)) result.add(key);
  }
  return result;
}

/** 並びはPUSH_KINDSの順に揃える（同じ集合なら同じ文字列になる）。 */
export function serializeDisabledKinds(disabled: ReadonlySet<PushKind>): string {
  return PUSH_KINDS.filter((kind) => disabled.has(kind)).join(",");
}
