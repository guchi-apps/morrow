#!/usr/bin/env node
// サーバー（TypeScript）とiOSアプリ（Swift）で揃えておく値・判定が食い違っていないかを照合する。
// Xcodeの無い環境（subpc・CI）でも動く。`pnpm test:unit` の `test/ios-consistency.test.ts`
// が同じ関数を使う。単独でも `node ios/scripts/check-consistency.mjs` で実行できる。
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (path) => readFileSync(join(root, path), "utf-8");

/** 問題の一覧を返す（空なら整合している）。 */
export function checkConsistency() {
  const problems = [];
  const appConfig = read("ios/Morrow/AppConfig.swift");
  const nativeApp = read("src/lib/native-auth/native-app.ts");
  const webViewModel = read("ios/Morrow/WebViewModel.swift");
  const nativeAuth = read("ios/Morrow/NativeAuth.swift");
  const pbxproj = read("ios/Morrow.xcodeproj/project.pbxproj");

  const swiftScheme = appConfig.match(/authCallbackScheme = "([^"]+)"/)?.[1];
  const tsScheme = nativeApp.match(/NATIVE_SCHEME = "([^"]+)"/)?.[1];
  if (!swiftScheme || swiftScheme !== tsScheme) {
    problems.push(`戻り先スキームが一致しません: Swift=${swiftScheme} / TS=${tsScheme}`);
  }

  // 戻り先のホスト（auth-callback）
  for (const host of ["auth-callback"]) {
    if (!nativeApp.includes(`://${host}`)) problems.push(`native-app.ts に ${host} がありません`);
    if (!webViewModel.includes(`"${host}"`)) problems.push(`WebViewModel.swift に ${host} がありません`);
  }

  // 横取りするパスは、Web側の入口と同じ
  for (const path of ["/auth/signin"]) {
    if (!appConfig.includes(`"${path}"`)) problems.push(`AppConfig.swift が ${path} を横取りしていません`);
  }
  // 引き継ぎの経路
  for (const path of ["auth/native/start", "/auth/native/consume"]) {
    if (!webViewModel.includes(path)) problems.push(`WebViewModel.swift が ${path} を使っていません`);
  }

  // 同一オリジン判定は、スキーム・ホスト・ポートまで見る（Morrow外はWebViewへ読み込まない）
  if (!/url\.scheme == baseURL\.scheme && url\.host == baseURL\.host && url\.port == baseURL\.port/.test(appConfig)) {
    problems.push("AppConfig.isAppURL がスキーム・ホスト・ポートの一致を見ていません");
  }
  if (!/openExternally\(url\)\s*\n\s*return \.cancel/.test(webViewModel)) {
    problems.push("WebViewModel.swift が外部URLをSafariで開いて .cancel していません");
  }

  // 認証シートは毎回エフェメラル（Safariの既存セッションに触れない）
  if (!nativeAuth.includes("prefersEphemeralWebBrowserSession = true")) {
    problems.push("認証シートがエフェメラルではありません");
  }

  // Bundle ID・表示名
  if (!pbxproj.includes("PRODUCT_BUNDLE_IDENTIFIER = com.gucchii.morrow;")) problems.push("Bundle ID が com.gucchii.morrow ではありません");
  if (!pbxproj.includes("INFOPLIST_KEY_CFBundleDisplayName = Morrow;")) problems.push("表示名が Morrow ではありません");

  // 開発用のURLをコミットしていない
  if (!/baseURL = URL\(string: "https:\/\/aide-bot\.gucchii\.com\/"\)!/.test(appConfig)) {
    problems.push("AppConfig.baseURL が本番URLではありません（開発用のまま？）");
  }

  // APNs（#475）: トピック（Bundle ID）・環境・通知の遷移先の判定・entitlements
  const apnsCore = read("src/lib/push/apns-core.ts");
  const topic = apnsCore.match(/APNS_TOPIC = "([^"]+)"/)?.[1];
  if (topic !== "com.gucchii.morrow") problems.push(`APNs の topic が Bundle ID と一致しません: ${topic}`);
  if (!/CODE_SIGN_ENTITLEMENTS = Morrow\.entitlements;/.test(pbxproj)) problems.push("pbxproj が Morrow.entitlements を指していません");
  if (!read("ios/Morrow.entitlements").includes("<key>aps-environment</key>")) problems.push("Morrow.entitlements に aps-environment がありません");
  if (!webViewModel.includes("/api/push/apns")) problems.push("WebViewModel.swift が /api/push/apns を使っていません");
  for (const env of ["production", "sandbox"]) {
    if (!read("ios/Morrow/PushRegistration.swift").includes(`"${env}"`)) problems.push(`PushRegistration.swift に ${env} がありません`);
    if (!apnsCore.includes(`"${env}"`)) problems.push(`apns-core.ts に ${env} がありません`);
  }
  if (!/hasPrefix\("\/\/"\)/.test(appConfig) || !appConfig.includes("0x20")) {
    problems.push("AppConfig.notificationTarget が // と制御文字を弾いていません");
  }

  // チャットの音声入力（#1313）: 口の名前・イベント名・登録
  const speechSwift = read("ios/Morrow/SpeechProvider.swift");
  const speechTs = read("src/lib/speech-input-core.ts");
  const handler = speechSwift.match(/handlerName = "([^"]+)"/)?.[1];
  if (!handler || handler !== speechTs.match(/NATIVE_SPEECH_HANDLER = "([^"]+)"/)?.[1]) {
    problems.push(`音声入力の口の名前が一致しません: Swift=${handler}`);
  }
  const eventName = speechSwift.match(/eventName = "([^"]+)"/)?.[1];
  if (!eventName || eventName !== speechTs.match(/NATIVE_SPEECH_EVENT = "([^"]+)"/)?.[1]) {
    problems.push(`音声入力のイベント名が一致しません: Swift=${eventName}`);
  }
  if (!webViewModel.includes("SpeechBridge.handlerName")) problems.push("WebViewModel.swift が音声入力の口を登録していません");
  for (const key of ["NSMicrophoneUsageDescription", "NSSpeechRecognitionUsageDescription"]) {
    if (!pbxproj.includes(`INFOPLIST_KEY_${key} =`)) problems.push(`pbxproj に ${key} がありません`);
  }

  // チャットのアラームカード（#1646）: 口の名前・登録・許可の文言
  const alarmSwift = read("ios/Morrow/AlarmProvider.swift");
  const alarmHandler = alarmSwift.match(/handlerName = "([^"]+)"/)?.[1];
  if (!alarmHandler || alarmHandler !== read("src/lib/alarm/core.ts").match(/NATIVE_ALARM_HANDLER = "([^"]+)"/)?.[1]) {
    problems.push(`アラームの口の名前が一致しません: Swift=${alarmHandler}`);
  }
  if (!alarmSwift.includes('"timerActivity": true') || !read("src/lib/alarm/core.ts").includes("record.timerActivity === true")) {
    problems.push("タイマーのライブアクティビティの印（timerActivity）が揃っていません");
  }
  if (!webViewModel.includes("AlarmBridge.handlerName")) problems.push("WebViewModel.swift がアラームの口を登録していません");
  if (!read("ios/Japanese-Info.plist").includes("<key>NSAlarmKitUsageDescription</key>")) {
    problems.push("Japanese-Info.plist に NSAlarmKitUsageDescription がありません");
  }
  if (!/-weak_framework",\s*AlarmKit/.test(pbxproj)) problems.push("pbxproj が AlarmKit を弱くリンクしていません（iOS 18〜25で起動できなくなる）");

  // タイマーのライブアクティビティ（#1692）: カウントダウンで予約するなら、描く側と型の共有が要る
  if (!read("ios/MorrowWidget/TimerLiveActivity.swift").includes("ActivityConfiguration(for: AlarmAttributes<MorrowAlarmMetadata>.self)")) {
    problems.push("ウィジェット拡張にタイマーのライブアクティビティがありません（無いとタイマーが鳴らないことがある）");
  }
  if (!read("ios/MorrowWidget/MorrowWidget.swift").includes("TimerLiveActivity()")) {
    problems.push("ウィジェットの一覧にタイマーのライブアクティビティがありません");
  }
  if ((pbxproj.match(/4B52A2203061842200F8C8D5 \/\* MorrowShared \*\/,/g) ?? []).length < 3) {
    problems.push("MorrowShared が本体とウィジェットの両方のターゲットに入っていません");
  }
  if (!read("ios/Japanese-Info.plist").includes("<key>NSSupportsLiveActivities</key>")) {
    problems.push("Japanese-Info.plist に NSSupportsLiveActivities がありません");
  }

  // アラーム・タイマーの差し色: ウィジェット拡張はアセットカタログを持たないので、値を二重に持つ
  const accent = JSON.parse(read("ios/Morrow/Assets.xcassets/AccentColor.colorset/Contents.json")).colors[0].color.components;
  const tint = read("ios/MorrowShared/AlarmMetadata.swift").match(
    /tint = Color\(red: (0x\w+) \/ 255\.0, green: (0x\w+) \/ 255\.0, blue: (0x\w+) \/ 255\.0\)/,
  );
  if (!tint || [accent.red, accent.green, accent.blue].some((value, i) => Number(value) !== Number(tint[i + 1]))) {
    problems.push("MorrowAlarmMetadata.tint が AccentColor と一致しません");
  }

  // 保存済みの画面で隠す入力欄（#1544）: Swiftが指すクラス名がWebの入力欄に付いていること
  const hidden = read("ios/Morrow/CachedPageView.swift").match(/<style>\.([\w-]+)\{display:none/)?.[1];
  if (!hidden || !new RegExp(`className="${hidden}[ "]`).test(read("src/components/hermes/chat-composer.tsx"))) {
    problems.push(`保存済みの画面で隠すクラスがWebの入力欄にありません: ${hidden}`);
  }

  // チャットの共有先とWebからの口は、両ターゲットとWebで同じ値にする。
  const chatBridge = read("ios/Morrow/ChatWidgetBridge.swift");
  const chatWidget = read("ios/MorrowWidget/ChatWidget.swift");
  const chatView = read("src/components/hermes/chat-view.tsx");
  const suite = chatBridge.match(/suite = "([^"]+)"/)?.[1];
  const chatKey = chatBridge.match(/key = "([^"]+)"/)?.[1];
  if (!suite || !chatWidget.includes(`suite = "${suite}"`)) problems.push("チャットの共有先が一致しません");
  for (const path of ["ios/Morrow.entitlements", "ios/MorrowWidget.entitlements"]) {
    if (!suite || !read(path).includes(`<string>${suite}</string>`)) problems.push(`${path} にチャットの共有先がありません`);
  }
  if (!chatKey || !chatWidget.includes(`key = "${chatKey}"`)) problems.push("チャットの共有キーが一致しません");
  // 太字の区間の鍵（#1696）: Webが送る名前と、本体・ウィジェットが読む名前を揃える
  const widgetTextSource = read("src/lib/hermes/widget-text.ts");
  for (const name of ["segments", "text", "bold"]) {
    if (!widgetTextSource.includes(`${name}:`) || ![chatBridge, chatWidget].every((source) => source.includes(`"${name}"`))) {
      problems.push(`チャットの共有の鍵が一致しません: ${name}`);
    }
  }
  const chatHandler = chatBridge.match(/handlerName = "([^"]+)"/)?.[1];
  if (!chatHandler || !chatView.includes(`handlers?.${chatHandler}`) || !webViewModel.includes("ChatWidgetBridge.handlerName")) {
    problems.push("チャットの共有口が一致しません");
  }

  // ウィジェット（#1482）: キーチェーンの共有グループ・読み書きの鍵・天気APIの宛先
  const widgetWrite = read("ios/Morrow/WidgetToken.swift");
  const widgetRead = read("ios/MorrowWeather/TokenStore.swift");
  for (const key of ["accessGroup", "service", "account"]) {
    const write = widgetWrite.match(new RegExp(`${key} = "([^"]+)"`))?.[1];
    const readValue = widgetRead.match(new RegExp(`${key} = "([^"]+)"`))?.[1];
    if (!write || write !== readValue) problems.push(`ウィジェットのトークンの ${key} が書く側と読む側で一致しません: ${write} / ${readValue}`);
  }
  for (const file of ["ios/Morrow.entitlements", "ios/MorrowWidget.entitlements"]) {
    if (!read(file).includes("$(AppIdentifierPrefix)com.gucchii.morrow.shared")) problems.push(`${file} にキーチェーンの共有グループがありません`);
  }
  if (!widgetWrite.includes("6AA3WFTR94.com.gucchii.morrow.shared")) problems.push("WidgetToken.swift のグループがチームIDと合っていません");
  if (!read("ios/MorrowWeather/WeatherClient.swift").includes('"https://aide-bot.gucchii.com/api/widget/weather"')) {
    problems.push("WeatherClient.swift の宛先が本番の /api/widget/weather ではありません");
  }
  // 地点の選択（#1491）: 一覧の宛先と、選択のidの形（Swift の WidgetPlaceEntity とサーバーの place-select.ts）
  const placeIntent = read("ios/MorrowWidget/PlaceIntent.swift");
  const placeSelect = read("src/lib/widget/place-select.ts");
  if (!placeIntent.includes('"https://aide-bot.gucchii.com/api/widget/places"')) {
    problems.push("PlaceIntent.swift の宛先が本番の /api/widget/places ではありません");
  }
  for (const [swiftKey, tsKey] of [["hereID", "HERE_PLACE"], ["homeID", "HOME_PLACE"]]) {
    const swiftValue = placeIntent.match(new RegExp(`${swiftKey} = "([^"]+)"`))?.[1];
    const tsValue = placeSelect.match(new RegExp(`${tsKey} = "([^"]+)"`))?.[1];
    if (!swiftValue || swiftValue !== tsValue) problems.push(`ウィジェットの地点のid ${swiftKey} がサーバーと一致しません: ${swiftValue} / ${tsValue}`);
  }
  // 注目のニュース（#1527）: APIの宛先と、押して開く画面
  if (!read("ios/MorrowWidget/NewsClient.swift").includes('"https://aide-bot.gucchii.com/api/widget/news"')) {
    problems.push("NewsClient.swift の宛先が本番の /api/widget/news ではありません");
  }
  if (!read("ios/MorrowWidget/NewsModels.swift").includes('"https://aide-bot.gucchii.com/topics"')) {
    problems.push("NewsModels.swift が開く画面が本番の /topics ではありません");
  }
  if (!/PRODUCT_BUNDLE_IDENTIFIER = com\.gucchii\.morrow\.Widget;/.test(pbxproj)) problems.push("ウィジェットのBundle IDが com.gucchii.morrow.Widget ではありません");
  if (!webViewModel.includes("WidgetToken.remove()")) problems.push("WebViewModel.swift がログアウト・ログイン画面でウィジェットのトークンを消していません");
  if (!read("ios/MorrowWidget-Info.plist").includes("NSWidgetWantsLocation")) problems.push("ウィジェットの Info.plist に NSWidgetWantsLocation がありません");


  // Apple WatchのMorrow（#1756）: 受け渡しの鍵・idの頭・上限・Bundle ID・背景モード
  const watchSync = read("ios/Morrow/WatchSync.swift");
  const watchStore = read("ios/MorrowWatch/WatchAlarmStore.swift");
  for (const key of ['"alarms"', '"armedId"', '"armedAt"', '"cancel"']) {
    if (!watchStore.includes(key)) problems.push(`WatchAlarmStore.swift が ${key} を使っていません`);
  }
  for (const key of ['"alarms"', '"armedId"', '"cancel"']) {
    if (!watchSync.includes(key)) problems.push(`WatchSync.swift が ${key} を使っていません`);
  }
  if (!watchSync.includes('prefix = "morrow-watch-alarm-"')) problems.push("WatchSync.swift のidの頭が morrow-watch-alarm- ではありません");
  if (!read("ios/Morrow/AlarmProvider.swift").includes("prefix = WatchSync.prefix")) problems.push("AlarmProvider.swift が WatchSync.prefix を使っていません");
  if (!/maxAhead: TimeInterval = 36 \* 60 \* 60/.test(watchStore)) problems.push("Watchの予約の上限が36時間ではありません（Swift）");
  if (!read("src/lib/alarm/core.ts").includes("WATCH_ALARM_MAX_AHEAD_MS = 36 * 60 * 60 * 1000")) problems.push("Watchの予約の上限が36時間ではありません（TS）");
  if (!pbxproj.includes("PRODUCT_BUNDLE_IDENTIFIER = com.gucchii.morrow.watchkitapp;")) problems.push("Watchアプリの Bundle ID が com.gucchii.morrow.watchkitapp ではありません");
  if (!pbxproj.includes("INFOPLIST_KEY_WKCompanionAppBundleIdentifier = com.gucchii.morrow;")) problems.push("Watchアプリの WKCompanionAppBundleIdentifier が本体の Bundle ID ではありません");
  if (!pbxproj.includes('dstPath = "$(CONTENTS_FOLDER_PATH)/Watch";')) problems.push("本体が Watch アプリを埋め込んでいません");
  if (!read("ios/MorrowWatch-Info.plist").includes("<string>alarm</string>")) problems.push("Watchアプリの Info.plist に alarm の背景モード（スマートアラーム）がありません");

  // Apple Watchの文字盤（#1796）: トークンの受け渡し・キーチェーン・Bundle ID・位置
  const watchToken = read("ios/MorrowWatch/WatchWidgetToken.swift");
  for (const key of ["accessGroup", "service", "account"]) {
    const write = watchToken.match(new RegExp(`${key} = "([^"]+)"`))?.[1];
    if (!write || write !== widgetRead.match(new RegExp(`${key} = "([^"]+)"`))?.[1]) problems.push(`Watchのトークンの ${key} が読む側と一致しません: ${write}`);
  }
  for (const key of ['"widgetToken"', '"widgetOwner"']) {
    if (!widgetWrite.includes(key) || !watchStore.includes(key)) problems.push(`文字盤用のトークンの鍵 ${key} がiPhoneとWatchで揃っていません`);
  }
  for (const file of ["ios/MorrowWatch.entitlements", "ios/MorrowWatchWidget.entitlements"]) {
    if (!read(file).includes("$(AppIdentifierPrefix)com.gucchii.morrow.shared")) problems.push(`${file} にキーチェーンの共有グループがありません`);
  }
  if (!read("ios/MorrowWatchWidget-Info.plist").includes("NSWidgetWantsLocation")) problems.push("文字盤の拡張の Info.plist に NSWidgetWantsLocation がありません");
  if (read("ios/MorrowWeather/WeatherLoader.swift").match(/hereID = "([^"]+)"/)?.[1] !== placeSelect.match(/HERE_PLACE = "([^"]+)"/)?.[1]) {
    problems.push("WeatherLoader.swift の現在地のidがサーバーと一致しません");
  }
  // Watchのスマートスタックのウィジェット（#1794）: iPhoneのアラームは別の鍵で渡し、一覧はWatchのApp Groupで共有する
  if (![watchSync, watchStore].every((source) => source.includes('"phoneAlarms"'))) problems.push("phoneAlarms の鍵が iPhone と Watch で揃っていません");
  const snapshotSuite = read("ios/MorrowWatchShared/AlarmSnapshot.swift").match(/suite = "([^"]+)"/)?.[1];
  for (const path of ["ios/MorrowWatch.entitlements", "ios/MorrowWatchWidget.entitlements"]) {
    if (!snapshotSuite || !read(path).includes(`<string>${snapshotSuite}</string>`)) problems.push(`${path} にアラームの共有先がありません`);
  }
  if (!pbxproj.includes("PRODUCT_BUNDLE_IDENTIFIER = com.gucchii.morrow.watchkitapp.Widget;")) problems.push("Watchのウィジェットの Bundle ID が com.gucchii.morrow.watchkitapp.Widget ではありません");
  if (!pbxproj.includes("/* MorrowWatchWidget.appex in Embed Foundation Extensions */,")) problems.push("WatchアプリがウィジェットをEmbedしていません");

  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = checkConsistency();
  if (problems.length > 0) {
    for (const problem of problems) console.error(`✖ ${problem}`);
    process.exit(1);
  }
  console.log("iOSアプリとサーバーの整合: OK");
}
