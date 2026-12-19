#!/usr/bin/env node
// 開発／CI用のダミーデータを投入する。
//
// `package.json` の `db:seed:ci` はこのファイルを指す。ローカルからは `pnpm db:seed:dev`
// （scripts/seed-dev-db.sh）が接続先を確かめてから呼ぶ。
//
// ここで作るユーザーは、開発用ログイン（#25）で入るバイパス対象のダミーユーザー。
// supabaseUserId の値は src/lib/ci-auth-bypass.ts の CI_BYPASS_SUPABASE_USER_ID と
// **必ず一致させること**（プレーンJSのスクリプトのためTSファイルを直接importせず、
// 値をこのファイルに直書きしている）。一致していないと、ログインは通るのに
// getCurrentUser() がnullを返し、画面が /login へ戻り続ける。

import { createHash } from "node:crypto";

import { PrismaClient } from "@prisma/client";

const CI_BYPASS_SUPABASE_USER_ID = "ci-screenshot-bot";

// 移行前の従量課金の記録（`/api/ai-usage`）に入るダミー。**#183で朝の見通しもCodexへ移ったので、これは
// 「移行前に残った記録」を再現するためだけの行**（BRIEFING_MODEL とは揃えない。揃えると
// 従量課金の節が常に空になり、その節の表示が壊れていても画面から気付けない）。
const BRIEFING_USAGE_MODEL = "claude-haiku-4-5";

const db = new PrismaClient();

const now = new Date();
const daysAgo = (days) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);


// ダミーの接続（#46）。空のままだと接続画面の「繋いでいるもの」側を確かめられない。
//
// **どちらも生成には渡らない状態にしてある。** 使えるトークンを持った接続を入れると、
// 開発環境で朝の見通しなどを動かすたびに実在しない資格情報で外部サービスへ繋ぎに行き、生成
// そのものが失敗する。休止中（enabled=false）と未接続（accessToken=null）の2つを置いて、
// 状態の出し分けだけを確かめられるようにしている。
const CONNECTION_SEEDS = [
  {
    label: "AIDE",
    slug: "aide",
    url: "https://aide.gucchii.com/mcp",
    enabled: false,
    accessToken: "dev-dummy-access-token",
  },
  {
    label: "Notion",
    slug: "notion",
    url: "https://mcp.notion.com/mcp",
    enabled: true,
    accessToken: null,
  },
];

// 通知の購読（#79）。設定の画面が「登録済みの端末」を件数で出すため、空だと
// その表示を確かめられない。
//
// **endpointは絶対に解決しないホストにしてある**（`.invalid` は予約済みTLD）。
// 実在するPushサービスのURLを入れると、開発環境で「試しに送る」を押すたびに
// 外部へリクエストが飛ぶ。
//
// **鍵は「長さの正しい」使い捨ての値にしてある。** web-pushは送信の前に長さを検証し
// （p256dhは65バイト、authは16バイト）、短いと名前解決より手前で
// `The subscription p256dh value should be 65 bytes long.` で落ちる。適当な文字列にすると、
// 開発環境で「試しに送る」を押したときの失敗の理由が本番と変わってしまう。
const PUSH_SUBSCRIPTION_SEEDS = [
  { endpoint: "https://push.invalid/dev-dummy-iphone", deviceLabel: "iPhone / Safari" },
  { endpoint: "https://push.invalid/dev-dummy-desktop", deviceLabel: "Linux / Chrome" },
];
const DUMMY_P256DH =
  "BBqwI5nKDsS6vttGU-N-qzS2IkGqA2l98SgR6YGlPINPwxqJ7zBmTv82tQz2X50h6LoERX2uoPgKf9bv9nfKcsg";
const DUMMY_AUTH = "iAo59Zn5euzmta2BpuwsSA";

// ニュース（#144）。ダッシュボードの「ニュース」と `/topics` の一覧を確かめるためのダミー。
// 実際の仕入れ（`codex --search exec`）は開発DBのシードでは走らせない——27秒掛かるうえ、
// サブスクの利用枠を消費する。**同じURLは `urlHash` で畳まれる**ので、何度流しても増えない。
//
// 種類（category）は3つすべてを入れてある。1種類だけだとチップの出し分けを画面で確かめられない。
// `fetchedMinutesAgo` は投入時刻からの相対で、24時間の期間を過ぎたものも1件入れてある
// （一覧にもダッシュボードにも出ないことを確かめる）。
const TOPIC_SEEDS = [
  {
    category: "life",
    title: "青森県津軽で線状降水帯、厳重警戒",
    summary: "気象庁が津軽地方に線状降水帯の発生を発表。大雨による土砂災害・河川の増水に厳重な警戒を呼びかけている。",
    lead: "青森の津軽で線状降水帯が出ているそうです。東北方面のご予定はありませんか",
    url: "https://example.com/news/dev-tsugaru-rain",
    sourceName: "テレビ朝日",
    // 重要度（#1527）。ウィジェットの並びに使う。省略した記事は未判定（0）。
    importance: 3,
    // 画像と紹介文（#1269）がある記事。画像の無い記事はリンクカードになる。
    imageUrl: "https://aide-bot.gucchii.com/icon-512.png",
    excerpt: "津軽では非常に激しい雨が同じ場所で降り続いている。自治体は早めの避難を呼びかけている。",
    fetchedMinutesAgo: 20,
  },
  {
    category: "general",
    title: "食料品の消費税1％化、表示猶予を調整",
    summary: "税率変更の前後2か月は税込み価格の表示を免除する特例を政府が検討。値札の付け替えが間に合わない小売店に配慮する。",
    lead: "食料品の消費税が1％になる話、値札の表示にしばらく猶予が付くそうですよ",
    url: "https://example.com/news/dev-tax-label",
    importance: 2,
    sourceName: "テレビ朝日",
    fetchedMinutesAgo: 20,
  },
  // 同じ出来事を別の媒体が報じたもの（#362）。ニュースの一覧では1件にまとまり「他の記事」に並ぶ。
  {
    category: "life",
    title: "津軽地方に線状降水帯が発生、気象庁が厳重警戒を呼びかけ",
    summary: "気象庁は青森県津軽地方に線状降水帯が発生したと発表。大雨による土砂災害や河川の増水に厳重な警戒を呼びかけている。",
    lead: "津軽の線状降水帯、他の媒体も伝えているそうです",
    url: "https://example.com/news/dev-tsugaru-rain-2",
    sourceName: "NHK",
    fetchedMinutesAgo: 25,
    createdMinutesAgo: 25,
  },
  {
    category: "tech",
    title: "Node.js 26がLTSに",
    summary: "Node.js 26が長期サポート（LTS）に入った。サポート期間は2029年4月まで。",
    lead: "Node.jsの新しい長期サポート版が出たそうです。そろそろ更新を考えますか",
    url: "https://example.com/news/dev-node-lts",
    sourceName: "Node.js",
    fetchedMinutesAgo: 20,
    // 前の回に取り込んだ記事が仕入れ直されて `fetchedAt` だけ進んだもの（#418）。既読の回に並び、NEWにならない。
    createdMinutesAgo: 302,
  },
  {
    category: "general",
    title: "ネパールの土石流、日本人1人が行方不明",
    summary: "ネパール中部で発生した土石流に日本人旅行者が巻き込まれた模様。外務省が現地の情報収集を続けている。",
    lead: "ネパールの土石流で日本の方が行方不明になっているそうです。心配ですね",
    url: "https://example.com/news/dev-nepal",
    sourceName: "NHK",
    fetchedMinutesAgo: 300,
    createdMinutesAgo: 300,
    // すでに秘書から振ったぶん（#278）。**これが無いと「二度は振らない」を画面から確かめられない**
    // ——全部が未振りだと、声かけが1件出たのが最新の1件なのか手当たり次第なのか分からない。
    spokenMinutesAgo: 240,
  },
  // 期間（24時間）を過ぎたもの。一覧にも吹き出しにも出ない。
  {
    category: "life",
    title: "首都圏の電車、来春のダイヤ改正を発表",
    summary: "来年3月のダイヤ改正で、平日朝の一部の列車が減便される。",
    lead: "来春のダイヤ改正で朝の電車が少し減るそうです",
    url: "https://example.com/news/dev-old-timetable",
    sourceName: "NHK",
    fetchedMinutesAgo: 60 * 30,
  },
];

async function main() {
  const user = await db.user.upsert({
    where: { supabaseUserId: CI_BYPASS_SUPABASE_USER_ID },
    update: {},
    create: {
      supabaseUserId: CI_BYPASS_SUPABASE_USER_ID,
      email: "ci-screenshot-bot@example.com",
      name: "開発用ダミーユーザー",
    },
  });

  console.log(`[aide-bot] バイパス用ユーザーをupsertしました: id=${user.id} name=${user.name}`);

  // メール通知の学習（#833）で学んだ傾向。画面の「学習した傾向」の一覧を確かめるため。未学習（null）のときだけ入れる
  if (user.mailLearnedRules === null) {
    await db.user.update({
      where: { id: user.id },
      data: {
        mailLearnedRules: [
          { text: "予約済みの列車・きっぷの出発前案内（変更・運休は知らせる）", notify: false, at: "2026-11-01" },
          { text: "カードの利用代金の確定・引き落としの案内", notify: true, at: "2026-11-02" },
        ],
      },
    });
  }

  // 使用量の記録（#133）。**これが無いと、使用量の画面の従量課金の節が「今日ぶん1件」だけになり、
  // 日別のグラフも表も空に近い状態でしか確かめられない。**
  //
  // - 朝の見通し（#79）: 移行前の記録（Claude）を再現する行。1日1回で、頼み直した日だけ2行になる
  // - お知らせの選定（#132）・ニュースの仕入れ（#144）: Codexで動くぶん（定額）
  const standaloneUsageExists = await db.apiUsage.count({
    where: { userId: user.id },
  });

  if (standaloneUsageExists === 0) {
    const standalone = [];

    // 古い日→今日。8日前だけ pause_turn で2回叩いた形にする。
    for (let daysBefore = 13; daysBefore >= 0; daysBefore -= 1) {
      const at = daysAgo(daysBefore);
      at.setHours(7, 0, 30, 0);

      const calls = daysBefore === 8 ? 2 : 1;
      for (let call = 0; call < calls; call += 1) {
        standalone.push({
          userId: user.id,
          feature: "briefing",
          model: BRIEFING_USAGE_MODEL,
          inputTokens: 8600 + call * 400 + daysBefore * 40,
          outputTokens: 560 + call * 40,
          cacheWriteTokens: 0,
          // 1日1回ではキャッシュの保持時間（5分）をとうに過ぎており、実際にも効かない（#56）。
          cacheReadTokens: 0,
          createdAt: new Date(at.getTime() + call * 40_000),
        });
      }

      // お知らせの選定はダッシュボードを開いている間だけ走る。毎日は積まない。
      if (daysBefore % 3 === 0) {
        const noticeAt = new Date(at.getTime());
        noticeAt.setHours(21, 10, 0, 0);
        standalone.push({
          userId: user.id,
          feature: "notice",
          model: "gpt-6-luna",
          inputTokens: 3200,
          outputTokens: 40,
          cacheWriteTokens: 0,
          cacheReadTokens: 8960,
          createdAt: noticeAt,
        });
      }

      // 使用量API（#297）が機能ごとに分けて返せるよう、残りの機能も少しずつ積む。
      // ニュースの仕入れ（#144）は入力が桁違いに大きい（検索を重ねるため）。自宅の取り込み（#167）は
      // 1日1回。機能ごとの記録を使用量API（#297）の応答から確かめるためのもの。
      if (daysBefore % 2 === 1) {
        const topicAt = new Date(at.getTime());
        topicAt.setHours(10, 5, 0, 0);
        standalone.push({
          userId: user.id,
          feature: "topic",
          model: "gpt-6-luna",
          inputTokens: 61364,
          outputTokens: 2727,
          cacheWriteTokens: 0,
          cacheReadTokens: 320000,
          createdAt: topicAt,
        });
      }
    }

    await db.apiUsage.createMany({ data: standalone });
    console.log(`[aide-bot] 使用量を投入しました: ${standalone.length}件`);
  }

  // モデル画面の使用量グラフ（#945）。用途別・日毎の積み上げを確かめるため、メールの判定・分析も積む。
  // 上のブロックは初回だけなので、すでにシード済みの開発DBでもメールの記録が無ければ足す。
  const mailUsageExists = await db.apiUsage.count({
    where: { userId: user.id, feature: { in: ["mail", "mail_suggest"] } },
  });

  if (mailUsageExists === 0) {
    const mailRows = [];
    for (let daysBefore = 13; daysBefore >= 0; daysBefore -= 1) {
      const at = daysAgo(daysBefore);
      at.setHours(12, 0, 0, 0);
      const triageCalls = 2 + (daysBefore % 4);
      for (let call = 0; call < triageCalls; call += 1) {
        mailRows.push({
          userId: user.id,
          feature: "mail",
          model: "gpt-6-luna",
          inputTokens: 1800 + call * 120,
          outputTokens: 220,
          cacheWriteTokens: 0,
          cacheReadTokens: 6000,
          createdAt: new Date(at.getTime() + call * 600_000),
        });
      }
      if (daysBefore % 3 !== 2) {
        mailRows.push({
          userId: user.id,
          feature: "mail_suggest",
          model: "gpt-6-sol",
          inputTokens: 9000 + daysBefore * 300,
          outputTokens: 900,
          cacheWriteTokens: 0,
          cacheReadTokens: 12000,
          createdAt: new Date(at.getTime() + 3_600_000),
        });
      }
    }
    await db.apiUsage.createMany({ data: mailRows });
    console.log(`[aide-bot] メールの使用量を投入しました: ${mailRows.length}件`);
  }

  // 外部サービスとの接続（#46）。slugは利用者の中で一意なのでupsertできる。
  for (const seed of CONNECTION_SEEDS) {
    await db.mcpConnection.upsert({
      where: { userId_slug: { userId: user.id, slug: seed.slug } },
      update: {},
      create: { ...seed, userId: user.id },
    });
  }

  const connectionCount = await db.mcpConnection.count({ where: { userId: user.id } });
  console.log(`[aide-bot] 外部サービスとの接続を投入しました: ${connectionCount}件`);

  // 通知の購読（#79）。一意制約は endpointHash（endpointのSHA-256）に張ってある。
  // MariaDBは長いTEXTへそのまま一意制約を張れないため（src/lib/push/subscriptions.ts）。
  for (const seed of PUSH_SUBSCRIPTION_SEEDS) {
    const endpointHash = createHash("sha256").update(seed.endpoint).digest("hex");
    const data = {
      userId: user.id,
      endpoint: seed.endpoint,
      endpointHash,
      p256dh: DUMMY_P256DH,
      auth: DUMMY_AUTH,
      deviceLabel: seed.deviceLabel,
    };

    await db.pushSubscription.upsert({ where: { endpointHash }, update: {}, create: data });
  }

  const subscriptionCount = await db.pushSubscription.count({ where: { userId: user.id } });
  console.log(`[aide-bot] 通知の購読を投入しました: ${subscriptionCount}件`);

  // ニュース（#144）。同じURLは畳まれる。日付は投入日（日本時間）にしておく。
  const publishedOn = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(now);
  // 前回この画面を開いた時刻（#418）。2時間前にしておくと、20分前の回がNEW・5時間前の回が既読になり、
  // 境目の線が出る。
  await db.user.update({ where: { id: user.id }, data: { topicsSeenAt: new Date(now.getTime() - 120 * 60 * 1000) } });
  for (const seed of TOPIC_SEEDS) {
    const { fetchedMinutesAgo, createdMinutesAgo, spokenMinutesAgo, ...rest } = seed;
    const urlHash = createHash("sha256").update(seed.url).digest("hex");
    const data = {
      ...rest,
      publishedOn,
      fetchedAt: new Date(now.getTime() - fetchedMinutesAgo * 60 * 1000),
      // 初めて取り込んだ時刻（#418）。省略した記事は仕入れた時刻と同じ（最新の回。NEWになる）。
      createdAt: new Date(now.getTime() - (createdMinutesAgo ?? fetchedMinutesAgo) * 60 * 1000),
      // すでに秘書から振ったニュース（#278）。一覧にもダッシュボードにも出る。
      spokenAt: spokenMinutesAgo ? new Date(now.getTime() - spokenMinutesAgo * 60 * 1000) : null,
    };

    await db.topic.upsert({
      where: { userId_urlHash: { userId: user.id, urlHash } },
      update: data,
      create: { userId: user.id, urlHash, ...data },
    });
  }

  console.log(`[aide-bot] ニュースを${TOPIC_SEEDS.length}件投入しました`);

  // 最近のアーカイブ（#1122）。メールの実体はAIDEにしか無いので、控え（IDと時刻だけ）を入れる。画面は件名を取れない行として出る
  for (const [messageId, hoursAgo] of [["seed-archived-1", 2], ["seed-archived-2", 30]]) {
    const archivedAt = new Date(now.getTime() - hoursAgo * 60 * 60 * 1000);
    await db.mailArchiveLog.upsert({
      where: { userId_messageId: { userId: user.id, messageId } },
      update: { archivedAt },
      create: { userId: user.id, messageId, archivedAt },
    });
  }

  // ニュースの種類（#345）。初期の3種類（`src/lib/topic-categories.ts` の `DEFAULT_TOPIC_CATEGORIES` と
  // 同じ値）に加え、自作の種類と、仕入れを外している種類を1件ずつ入れる（管理画面の各状態を
  // 確かめるため）。`topicCategoriesReady` を立てておかないと、初回の読み出しが3種類を重ねて入れる。
  const TOPIC_CATEGORY_SEEDS = [
    { key: "general", label: "世の中のこと", short: "世の中", scope: "政治・経済・社会の主な出来事（日本のもの、および日本に影響する海外のもの）", enabled: true },
    { key: "life", label: "暮らしに関わること", short: "暮らし", scope: "値上げ・制度や手続きの変更・災害や気象・交通など、日本での暮らしに直接関わること", enabled: true },
    { key: "tech", label: "技術とAI", short: "技術", scope: "ソフトウェア開発・AI・IT業界の動向（新しいリリース・大きな変更・障害など）", enabled: true },
    { key: "c_devlocal01", label: "地元のできごと", short: "地元", scope: "東京都内の鉄道の運行情報や、新しい商業施設の開業", enabled: true },
    { key: "c_devpaused01", label: "スポーツ（お休み中）", short: "スポーツ", scope: "プロ野球とサッカー日本代表の試合結果", enabled: false },
  ];
  for (const [index, seed] of TOPIC_CATEGORY_SEEDS.entries()) {
    await db.topicCategory.upsert({
      where: { userId_key: { userId: user.id, key: seed.key } },
      create: { userId: user.id, sortOrder: index, ...seed },
      update: { sortOrder: index, ...seed },
    });
  }
  await db.user.update({ where: { id: user.id }, data: { topicCategoriesReady: true } });
  console.log(`[aide-bot] ニュースの種類を${TOPIC_CATEGORY_SEEDS.length}件投入しました`);

  // 定時のお知らせ（#344）のダミー。有効・無効の両方を入れておく（画面で状態の出し分けを確かめるため）。
  await db.scheduledPush.deleteMany({ where: { userId: user.id } });
  await db.scheduledPush.createMany({
    data: [
      { userId: user.id, daysMask: 0b0111110, hour: 7, minute: 30, category: "all", enabled: true },
      { userId: user.id, daysMask: 0b1000001, hour: 9, minute: 0, category: "tech", enabled: false },
    ],
  });

  // 天気ページ（#695）の登録地点のダミー。自宅はAIDEの地点から来るので持たない。
  await db.weatherPlace.deleteMany({ where: { userId: user.id } });
  await db.weatherPlace.createMany({
    data: [
      { userId: user.id, name: "三条市", latitude: 37.64, longitude: 138.96, quakeNotify: true },
      { userId: user.id, name: "燕市", latitude: 37.67, longitude: 138.88 },
    ],
  });
  console.log("[aide-bot] 天気の登録地点を2件投入しました");

  // 地震の通知（#1703）のダミー。通知する地点の設定と、チャットのカード（予測・実測・観測なし）。実在しない震源・地名。
  await db.quakeSetting.deleteMany({ where: { userId: user.id } });
  await db.quakeSetting.create({
    data: { userId: user.id, notifyHome: true, notifyCurrent: true, currentLatitude: 37.64, currentLongitude: 138.96, currentMunicipalityCode: "15205", currentName: "三条市", currentAt: new Date(now.getTime() - 30 * 60 * 1000) },
  });
  await db.quakeAlert.deleteMany({ where: { userId: user.id } });
  await db.quakeAlert.createMany({
    data: [
      { userId: user.id, eventId: "20260101000001", kind: "predicted", placeLabel: "三条市・自宅", intensity: "3", epicenter: "架空の沖", magnitude: "5.8", occurredAt: new Date(now.getTime() - 40 * 60 * 1000), createdAt: new Date(now.getTime() - 40 * 60 * 1000) },
      { userId: user.id, eventId: "20260101000001", kind: "observed", placeLabel: "三条市", intensity: "2", epicenter: "架空の沖", magnitude: "5.8", occurredAt: new Date(now.getTime() - 40 * 60 * 1000), createdAt: new Date(now.getTime() - 35 * 60 * 1000) },
      { userId: user.id, eventId: "20260101000002", kind: "none", placeLabel: "", intensity: "", epicenter: "架空の湾", magnitude: "4.9", occurredAt: new Date(now.getTime() - 3 * 60 * 60 * 1000), createdAt: new Date(now.getTime() - 3 * 60 * 60 * 1000) },
    ],
  });
  console.log("[aide-bot] 地震の通知の設定と記録を投入しました");

  // メールから登録した内容の控え（#750）のダミー。メール本体はAIDEにあるので、存在しないIDでも画面に出るのは詳細を開いたときだけ。
  await db.mailFlowRecord.deleteMany({ where: { userId: user.id } });
  await db.mailFlowRecord.createMany({
    data: [
      { userId: user.id, messageId: "seed-mail-1", kind: "payment", summary: "東京電力 / 8,420円 / 11/5", status: "done", contentKey: "seed-payment" },
      { userId: user.id, messageId: "seed-mail-1", kind: "task", summary: "契約更新の書類を出す / 期限 11/20", status: "done", contentKey: "seed-task" },
      { userId: user.id, messageId: "seed-mail-1", kind: "subscription", summary: "動画配信 / 1,290円 / 毎月", status: "opened", contentKey: "seed-sub" },
    ],
  });

  // メールと予定・タスクの紐づけ（#834）のダミー。予定・タスクのidはAIDEのものなので、実在しない値でもメール詳細の欄には出る
  // （ダッシュボードの✉は、AIDEが同じidの予定を返したときだけ付く）。
  await db.mailLink.deleteMany({ where: { userId: user.id } });
  await db.mailLink.createMany({
    data: [
      { userId: user.id, messageId: "seed-mail-1", kind: "event", targetId: "seed-event-1", calendarId: "seed-calendar", title: "とき313号で東京→燕三条", dateText: "2026-11-09", source: "created" },
      { userId: user.id, messageId: "seed-mail-1", kind: "task", targetId: "seed-task-1", calendarId: null, title: "出張精算の準備", dateText: "2026-11-12", source: "manual" },
    ],
  });

  // Hermesの提案（#748）のダミー。承認待ち（要確認の欄あり）・実行済み・期限切れを1件ずつ。実行はAIDE接続が要るので押しても通らない。
  await db.hermesProposal.deleteMany({ where: { userId: user.id } });
  const inOneHour = new Date(Date.now() + 60 * 60 * 1000);
  await db.hermesProposal.createMany({
    data: [
      {
        userId: user.id,
        sessionId: "seed-session",
        callId: "seed-call-1",
        tool: "import_payment",
        status: "pending",
        expiresAt: inOneHour,
        idempotencyKey: "morrow-hermes-seed-1",
        args: {
          values: { gmailMessageId: "seed-mail-1", place: "関西電力", name: "電気料金 10月分", amount: null, date: "2026-11-05", usage: null, originalAmount: null, originalCurrency: null, confidence: 0.6 },
          summary: "電気料金の請求を家計簿へ登録",
          preview: null,
          previewFailed: false,
        },
      },
      {
        userId: user.id,
        sessionId: "seed-session",
        callId: "seed-call-2",
        tool: "delete_event",
        status: "done",
        expiresAt: inOneHour,
        idempotencyKey: "morrow-hermes-seed-2",
        outcome: "deleted",
      },
      {
        userId: user.id,
        sessionId: "seed-session",
        callId: "seed-call-3",
        tool: "create_subscription",
        status: "expired",
        expiresAt: new Date(Date.now() - 60 * 1000),
        idempotencyKey: "morrow-hermes-seed-3",
      },
      // 確認待ちの「うまくいかなかった」（#1422）に出る2件: 失敗と、結果不明のままの期限切れ
      {
        userId: user.id,
        sessionId: "seed-session",
        callId: "seed-call-4",
        tool: "delete_event",
        status: "failed",
        expiresAt: new Date(Date.now() - 60 * 1000),
        idempotencyKey: "morrow-hermes-seed-4",
        outcome: "error",
      },
      {
        userId: user.id,
        sessionId: "seed-session",
        callId: "seed-call-5",
        tool: "import_payment",
        status: "expired",
        expiresAt: new Date(Date.now() - 60 * 1000),
        idempotencyKey: "morrow-hermes-seed-5",
        outcome: "unknown_expired",
      },
    ],
  });
  console.log("[aide-bot] Hermesの提案のダミーを5件投入しました");

  // Hermesの自動の書き込みの記録（#1422の「うまくいかなかった」に失敗の1件が出る）。確認待ちの印は空にしておく
  await db.hermesActionLog.deleteMany({ where: { userId: user.id } });
  await db.hermesActionLog.createMany({
    data: [
      { userId: user.id, sessionId: "seed-session", tool: "mcp_aide_create_task", ok: true },
      { userId: user.id, sessionId: "seed-session", tool: "mcp_aide_update_event", ok: false },
    ],
  });
  await db.pendingDismissal.deleteMany({ where: { userId: user.id } });

  // 定期実行（#1363）のダミー。有効・停止中・失敗を1件ずつ。画面は HERMES_PROFILE_OWNER_EMAIL がダミー利用者のときだけ開ける。
  await db.hermesSchedule.deleteMany({ where: { userId: user.id } });
  await db.hermesSchedule.createMany({
    data: [
      { userId: user.id, title: "週末のお出かけ提案", prompt: "週末のオススメお出かけポイントを3つ、天気と予定を見て提案してください。", daysMask: 0b0100000, hour: 18, minute: 0, lastRunAt: new Date(Date.now() - 6 * 24 * 60 * 60 * 1000), lastStatus: "done", lastSessionId: "seed-session" },
      { userId: user.id, title: "朝の予定まとめ", prompt: "今日の予定と期限の近いタスクを短くまとめてください。", daysMask: 0b0111110, hour: 7, minute: 0, enabled: false },
      { userId: user.id, title: "引き落とし前の確認", prompt: "今週の引き落としと残高を確認してください。", daysMask: 0b0000010, hour: 8, minute: 30, lastRunAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000), lastStatus: "failed", lastError: "Hermesに届きません（DeskMiniが止まっている可能性があります）。" },
    ],
  });

  // 会話のテーマ（#1626）のダミー。発言の本文はHermesの履歴にあるので、画面の中身は同じidと時刻を返すブリッジのスタブが要る。
  // 一覧の画面はこれだけで確かめられる。チャットの入口は TYPESAFE_API_KEY があるときだけ出る
  await db.chatThread.deleteMany({ where: { userId: user.id } });
  await db.chatTurnMark.deleteMany({ where: { userId: user.id } });
  const threadBase = Date.now() - 3 * 24 * 60 * 60 * 1000;
  for (const [index, title] of ["旅行の持ち物", "部屋の掃除の段取り"].entries()) {
    const at = [0, 1].map((n) => new Date(threadBase + index * 24 * 60 * 60 * 1000 + n * 60 * 1000));
    await db.chatThread.create({
      data: { userId: user.id, title, lastAt: at[1], marks: { create: at.map((time) => ({ userId: user.id, sessionId: "seed-thread-session", at: time })) } },
    });
  }
  console.log("[aide-bot] 会話のテーマのダミーを2件投入しました");

  // 別の会話（#1749）のダミー。左メニューと本流のリンクはこれで確かめられる。開いた画面の中身はブリッジのスタブが要る
  await db.hermesSession.deleteMany({ where: { userId: user.id, kind: "sub" } });
  await db.hermesSession.createMany({
    data: [
      { userId: user.id, sessionId: "seed-sub-moving", kind: "sub", title: "春の引っ越し", lastTurnAt: new Date(Date.now() - 2 * 60 * 60 * 1000) },
      { userId: user.id, sessionId: "seed-sub-done", kind: "sub", title: "車の買い替え", lastTurnAt: new Date(threadBase), doneAt: new Date() },
    ],
  });
  console.log("[aide-bot] 別の会話のダミーを2件投入しました");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect();
  });
