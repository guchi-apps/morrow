# Morrow iOSアプリ

本番Morrow（`https://aide-bot.gucchii.com/`）をiPhoneの独立したアプリとして開くための、SwiftUI + WKWebView の薄い殻です（#441）。
**画面・会話・履歴・AIDE連携はすべてWeb版（既存サーバー）が正本**で、ここには「Web版を開く・Googleログインを認証シートで往復させる・通信できないときに再試行させる」ことしか書いていません。Web/PWA版の挙動は変えていません。方式・署名・配布手順は YoteiFlow の `ios/` と同じ構成です。

| 項目 | 値 |
|---|---|
| 表示名 | Morrow |
| Bundle ID | `com.gucchii.morrow` |
| 署名 | Automatic（Apple Developer Program のチーム `6AA3WFTR94`。kurashio・YoteiFlow と同じチーム） |
| 対応 | iPhone（縦向き）・iPad（縦横・全向き）・iOS 18以上。iPadでもiPhone互換モードにならず、Web側の `md`（768px以上）の2カラム表示になる（#482） |
| 認証シートの戻り先 | `morrow://auth-callback` |
| Push Notifications | 使う（#475。APNs）。`Morrow.entitlements` の `aps-environment` |
| Associated Domains | 使う（#619。Universal Links。`Morrow.entitlements` の `applinks:aide-bot.gucchii.com`） |
| App Group | `group.com.gucchii.morrow.widget`（チャットのウィジェットが返信を受け取るために使う。本体・ウィジェットの両方の entitlements に持つ） |

## 更新が要る場所

| 変えたもの | Web/PWA | iOSアプリ |
|---|---|---|
| 画面・機能・会話・サーバー（`src/`） | mainへマージ → 自動デプロイ | 何もしなくてよい（次に開いたとき新しい画面が出る） |
| アプリの殻（`ios/`） | 影響なし | Xcodeで入れ直す／TestFlightへ新しいビルドを上げる |

## ビルド方法（Mac + Xcode）

**subpc には Xcode が無い**ため、ビルド・実機確認はMacで行います。

1. Xcode 27系を使う（`project.pbxproj` は `objectVersion = 110`。古いXcodeでは開けない）
2. `open ios/Morrow.xcodeproj`
3. スキーム `Morrow`・実行先を自分のiPhoneにし、Signing & Capabilities の Team が Apple Developer Program のチームになっていることを確かめて ⌘R
4. 初回は iPhone の 設定 → プライバシーとセキュリティ → デベロッパモード をオンにし、設定 → 一般 → VPNとデバイス管理 で開発者証明書を信頼する

## TestFlight で配布する

**mainへのデプロイ後に、GitHub Actions（macOSランナー）が自動でTestFlightの内部テストへ配布します**（#448。YoteiFlow・kurashioと同じ方式）。Mac での手動アップロード（下記）は予備の経路です。TestFlight のビルドは90日で期限切れになるため、期限が近いときは `ios-testflight.yml` を手動実行します。

### 自動配布の流れ

`Deploy to Production`（main）成功 → `ios-testflight-trigger.yml` が `ios-testflight.yml` を起動 → 判定（`ios/scripts/ios-changes.mjs`）→ 署名・アーカイブ・書き出し・アップロード → 処理待ち・内部グループへ配布（`ios/scripts/asc-api.mjs`）→ 印のタグ `ios-testflight/<ビルド番号>`。

- **配るのは `ios/Morrow/`・`ios/Morrow.xcodeproj/` に実質的な変更があるときだけ**（README・scripts・版番号の行だけの差分は数えない）。Webだけの更新ではビルドしない。比べる相手は最後に配布し終えたタグ。タグが無い初回は必ず配る
- 判定だけ見たいときは Actions →「iOS TestFlight」→ Run workflow で `dry_run` にチェック。sha を指定すればそのコミット（main上のもの）を配る
- iOSの失敗はWebのデプロイとは別のrunで赤くなる（Webの本番反映は済んでいる）。失敗した run は「Re-run failed jobs」か同じ shaで手動実行し直す（アップロード済みのビルドは二重に上げない）
- ビルド番号は `run_number*100+run_attempt`。署名はクラウド署名（APIキー＋`-allowProvisioningUpdates`）。使い捨てランナーで作られた Development 証明書は署名の前後で失効させる（溜まると上限に達する）
- CIの書き出しは `ios/scripts/ExportOptions.plist`（`destination=export`。IPAを書き出してから `altool` で上げる）。手動経路は `ios/ExportOptions.plist`（`destination=upload`）
- `develop`→`main` のPRには、`ios/` に配布物の変更があると `ios-rebuild-notice.yml` がコメントで知らせる
- 内部グループが複数あるときは repository variable `TESTFLIGHT_GROUP` にグループ名を入れる

### 自動配布の初期設定（手作業）

1. 下記「初回だけ」の App Store Connect のアプリ登録と内部グループ作成
2. GitHub の secret `ASC_KEY_ID`・`ASC_ISSUER_ID`・`ASC_KEY_P8`（`.github/secrets-manifest.tsv` に行がある。値は 1Password の `apps/AppStoreConnect`）。個人アカウントで `scripts/sync-github-secrets.sh --dry-run` → 本実行（またはActionsの Sync Secrets）
3. 未登録のままでも Web のデプロイは失敗せず、iOS配布のジョブだけが認証エラーで止まる
4. APIキーが失効したら、App Store Connect で新しいキーを作って 1Password を更新し、同期し直す

### 手動で上げる（予備）

**この経路のビルドとアップロードは Mac でしかできません。**

| 項目 | 値・運用 |
|---|---|
| App Store Connect のアプリ | 名前 `Morrow`・Bundle ID `com.gucchii.morrow`・チーム `6AA3WFTR94`（初回だけ手作業） |
| 輸出コンプライアンス | `INFOPLIST_KEY_ITSAppUsesNonExemptEncryption = NO`（標準のHTTPS通信のみ） |
| アイコン | `AppIcon.appiconset` の1024px（アルファ無し）。`public/icon.svg`（承認済みのMマーク）から書き出したもの |
| 版番号（`MARKETING_VERSION`） | `package.json` の `version` と揃える。`pnpm version`（リリースの版上げ）が `package.json` の `scripts.version` から `sync-version.mjs` を実行して同じコミットへ含める。手動でも `node ios/scripts/sync-version.mjs`（冪等）。自動配布はずれていると止まる |
| ビルド番号（`CURRENT_PROJECT_VERSION`） | アップロードのたびに増える必要がある。自動配布は run 番号から決める。手動スクリプトが Archive 時に日時（`YYYYMMDDHHMM`）で上書きする（`IOS_BUILD_NUMBER` で固定も可） |

### 初回だけ（手作業・本人の操作）

1. [App Store Connect](https://appstoreconnect.apple.com/) → マイApp → 「+」→ 新規App。プラットフォーム iOS・名前 Morrow・プライマリ言語 日本語・Bundle ID `com.gucchii.morrow`・SKU は任意（例 `morrow`）。Bundle ID が候補に出ない場合は Developer サイトの Identifiers で `com.gucchii.morrow` を先に登録する
2. App Store Connect API キーは**新しく作らず共用**する（APIキーはチーム単位）。1Password の `apps/AppStoreConnect` の `key-id`・`issuer-id`・`key-p8` を `ios/asc.env.tpl` が参照している
3. TestFlight →「内部テスト」にグループを作り、自分を追加
4. サーバー側の確認（下記「Supabase側の設定」）

### ビルドを上げるたび（subpc から1コマンド）

**Web側が main へデプロイされた後に**、`main` から上げます。

```bash
node ios/scripts/sync-version.mjs          # 版番号を package.json に揃える（差分があればコミットしてmainへ）
ios/scripts/remote-upload-testflight.sh    # Mac で main を取り込み、TestFlight へ上げる
```

- Mac 側の前提: チェックアウトが `$HOME/apps/morrow` にある（別の場所なら `MAC_REPO_DIR='$HOME/x'`）・Xcode・1Password CLI（`op`）にサインイン済み・ログインキーチェーンが開いている
- `MAC_HOST`（既定 `guchimac-mini`）・`MAC_REPO_DIR`・`IOS_BRANCH`・`IOS_SKIP_PULL=1`・`IOS_BUILD_NUMBER` を環境変数で上書きできる。作業ツリーに未コミットの変更があると中止する
- Mac の前にいるなら `op run --env-file=ios/asc.env.tpl -- ios/scripts/upload-testflight.sh`
- スクリプトは `check-consistency.mjs` → `xcodebuild archive` → `xcodebuild -exportArchive`（App Store Connect へ直接アップロード）を順に実行し、**どれかが失敗したらそこで止まる**。**終了コードをパイプで隠さないこと**（`| tee` 等を付けない）。成功と表示されるのはアップロードまで通った場合だけ
- **subpc からは実行結果を確かめられない**。初回は Mac で1回通して確かめる

## 開発環境と本番の切り替え

`Morrow/AppConfig.swift` の `baseURL` だけを変えます。LAN IP の `http://` のままでは Supabase Auth のリダイレクトが戻れないため、sslip.io や `pnpm dev:https`（tailnet）のホスト名を使います。**戻すのを忘れてコミットしないこと**（`node ios/scripts/check-consistency.mjs` と `pnpm test:unit` が本番URLかを確かめます）。

## Supabase側の設定

**新しく登録するURLは不要**な設計です。認証シートが開くのは Web版の `/auth/native/start` で、Supabase・Google に返るのは既存の `https://aide-bot.gucchii.com/auth/callback` だけです。`morrow://` へ戻すのはサーバーで、許可リストには登録しません。

ただし戻り先が `/auth/callback?native=1&challenge=…&next=…` とクエリ付きになります。Supabase の Redirect URLs が完全一致だけだと弾かれる可能性があるため、**実機で最初のログインが通るかを確かめてください**。通らなければ `https://aide-bot.gucchii.com/auth/callback**` のようにワイルドカードを足します（共有Supabaseプロジェクトの設定）。

## 仕組み

### Googleログイン（認証シート → 引き継ぎコード → WebView）

`ASWebAuthenticationSession` と `WKWebView` は Cookie を共有しません。Morrow のログインは `@supabase/ssr` の Cookie セッションなので、次の方式でWebViewへ引き継ぎます。**認証シートは毎回エフェメラル**（Safariの既存ログインに触れない代わりに、毎回Googleの入力が要る）。

1. Web の `/login` の「Googleでログイン」（素の `<a href="/auth/signin?next=…">`）を、アプリが捕まえてWebView内では開かない
2. アプリが PKCE の `verifier`（乱数）と `challenge`（S256）を作り、認証シートで `/auth/native/start?challenge=…&next=…` を開く
3. Google → Supabase → サーバーの `/auth/callback?native=1&…`。**許可メールアドレス（`ALLOWED_GOOGLE_EMAILS`）の確認とユーザー作成は Web版と同じ箇所**で行い、許可外は `morrow://auth-callback?error=not_allowed`
4. サーバーはセッションのトークンを暗号化して60秒だけDBへ置き、**トークンではなく一度限りのコード**だけを `morrow://auth-callback?code=…` で返す
5. アプリはWebViewの中から `POST /auth/native/consume`（本文に `code` と `verifier`）を呼び、通常の Supabase SSR Cookie を受け取ってから `next` を開く（ここでも許可リストを再確認する）

使用済み・期限切れ・別用途・verifier不一致のコードはすべて同じ拒否。トークンは、URL・アプリのログ・Swiftのコードのどこにも出ません。コードは `verifier` が無ければ消費できないので、他のアプリが `morrow://` を横取りしてもログインできません。取消・失敗・許可外では履歴を出さず `/login` へ戻り、もう一度ログインを試せます。

### ログアウト・セッション失効

ログアウトは Web のフォーム（`POST /auth/signout`）のままで、このアプリのセッションだけを終わらせます（`signOutThisApp()`・scope: local）。共有Supabaseの他アプリ・他端末はログアウトされません。許可リストから外れたアカウントやセッション失効は、middlewareが `/login` へ戻します。ログイン状態は WKWebView の既定データストアに残り、再起動しても維持されます。

### 外部リンク・通信失敗・ダイアログ

- **`https://asset.gucchii.com/…` はAsset ManagerのiOSアプリへ渡す**（#744。`AppConfig.assetManagerAppURL`。`assetmanager://open?path=<パス>`。受け側は asset-manager#1212）。アプリが無い・開けないときは `open` の完了ハンドラの失敗でSafariへ落とす。ホスト・スキーム（`asset.gucchii.com`・`assetmanager`）は asset-manager の `ios/AssetManager/AppConfig.swift` と手で揃える（別リポジトリのため自動照合なし）
- Morrowと同一オリジン（スキーム・ホスト・ポート）だけをWebView内で開き、他はSafariで開く（`AppConfig.isAppURL`）。外へ渡すのは `http`・`https`・`mailto` だけ（`AppConfig.canOpenExternally`。`tel:`・`sms:`・独自スキームは確認なしで他アプリを起動しうるので無視する。#465）
- 通信できない・5xx のときは `ConnectionErrorView` が理由と「再読み込み」を出す。回線が戻れば自動で読み直す。再接続後はサーバーの履歴がそのまま読める（送信中に切れた発言は、再読み込み後の履歴に残っているかで確認する）
- `alert` / `confirm` は `WKUIDelegate` で実装（無いと確認が常に「キャンセル」になる）

### チャットの音声入力（#1313）

チャットの入力欄のマイクは、殻の口 `morrowSpeech`（`SpeechProvider.swift`）で聞き取る。WKWebViewでWeb Speech APIが動くかは確かめていないので、**殻ではWeb Speech APIへ落とさない**（Web側は `src/lib/speech-input.ts`。ブラウザだけWeb Speech API）。

- **認識器**: iOS 26以降で日本語のモデルが取り込み済みなら SpeechAnalyzer／SpeechTranscriber（端末内のAIモデル）。未取り込みなら裏で取り込みを始め、その回は SFSpeechRecognizer（端末内で認識できる端末では `requiresOnDeviceRecognition`）。iOS 18〜25も SFSpeechRecognizer
- **1回押して1回聞き取るだけ**（旧音声バーの不具合〔#155・#164・#179・#197〕は、読み上げの後に続けて聞き取る連続会話で起きた）。止まるのは、もう一度押す・話し始めてから2秒の無音・話し始める前の8秒・60秒の上限・アプリが裏へ回ったとき（`WebViewModel.stopSpeech()`）
- 途中経過は `callAsyncJavaScript` でWebのイベント `morrow-speech`（`{ id, type: "text" | "end", text?, error? }`）として返す。`id` は開始の返事の番号で、Webは別の回のイベントを捨てる。口の名前・イベント名は `ios/scripts/check-consistency.mjs` が照合する
- 音声・文字は保存しない・Morrowのサーバーへ送らない（文字は利用者が送信したときだけHermesへ渡る）。利用目的は `INFOPLIST_KEY_NSMicrophoneUsageDescription`・`INFOPLIST_KEY_NSSpeechRecognitionUsageDescription`
- **subpcにXcodeが無いので、Swiftのコンパイルは配布のCI（Xcode 27）で初めて確かめる。** SpeechAnalyzer（iOS 26のAPI）は実機で未確認

### チャットのアラーム・タイマーカード（#1646・#1674）

チャットのアラームカードの「アラームを設定」とタイマーカードの「タイマーを開始」は、殻の口 `morrowAlarm`（`AlarmProvider.swift`）がAlarmKitで予約する（Web側は `src/lib/alarm/native.ts`・`src/lib/timer/core.ts`）。アラームは `schedule`（絶対時刻）、タイマーは `timer`（押した時点から指定秒数の**カウントダウン**＝`AlarmConfiguration.timer`。#1692）。残り時間のライブアクティビティはウィジェット拡張の `TimerLiveActivity.swift` が描き（型は両ターゲットに入る `MorrowShared/`。本体の `Info.plist` に `NSSupportsLiveActivities`）、**これが無いとタイマーが鳴らないことがある**。

- **Apple Watchへの通知（#1675）は別の口（`watchQuery`・`watchSchedule`・`watchCancel`）で、AlarmKitではなくローカル通知（`UNUserNotificationCenter`）を予約する。** iOS 18以降で使える。Watchへ転送されるのはiPhoneがロック中などに限られる
- **（アラーム・タイマーは）iOS 26以降だけ。** それより前は `query` に `available: false` を返し、カードは「iOS 26以降が必要」と出す。AlarmKitは `OTHER_LDFLAGS` の `-weak_framework AlarmKit` で弱くリンクする（iOS 18〜25で起動できなくならないように。`check-consistency.mjs` が確かめる）
- 初回の予約で許可を求める。利用目的は `Japanese-Info.plist` の `NSAlarmKitUsageDescription`
- アラームを予約できるのは今から7日以内。タイマーは1秒〜24時間。タイマーが鳴る時刻は許可を得た後に決める（#1681）
- 予約済みの一覧（`query` の `alarms`）は、Morrowが予約した固定時刻のアラームのうちタイマーでないもの。`timers` はタイマーとして予約したもの（idと設定した秒数・鳴る時刻 `endsAt`）。AlarmKitは区別も終了時刻も返さないので、タイマーの印（id→秒数・終了時刻）は端末の `UserDefaults` にだけ持ち、`query` で鳴り終えた・止めた印を消す。**一時停止を足すと終了時刻がずれる**
- **実機の確認（#1692）**: 30秒・3分のタイマーが指定どおりに鳴る／カード・ロック画面・Dynamic Islandの残り時間が数え下がる／取り消すとライブアクティビティが消える／ライブアクティビティを設定でオフにしても鳴る
- `query` が `timers` を返さない旧アプリでは、カードが「アプリを更新」と出す。「ロック画面でも残り時間を確認できます」は `query` が `timerActivity: true` を返すアプリだけに出す
- 差し色は資産名ではなく `MorrowShared` の `MorrowAlarmMetadata.tint`（ウィジェット拡張にアセットカタログが無いため。`AccentColor` と同じ値を `check-consistency.mjs` が照合する）
- 睡眠モード（ヘルスケアの睡眠スケジュール）の起床時刻は変えない（他のアプリから変える公開APIが無い）
- **subpcにXcodeが無いので、Swiftのコンパイルは配布のCIかMac miniの事前検証で確かめる。** カウントダウンのタイマーと固定時刻のアラームの鳴動は実機で未確認

### Apple WatchのMorrow（#1756）

`MorrowWatch/`（watchOSアプリ。Bundle ID `com.gucchii.morrow.watchkitapp`・watchOS 11以降）は、Watch向けの通知カード（`target: "watch"`）の予約を受け取り、**スマートアラームの実行枠（`WKExtendedRuntimeSession`）で止めるまで続く振動**を鳴らす。本体へ埋め込み（「Embed Watch Content」）、TestFlightでは本体と一緒に配られる。

- 受け渡しはWatchConnectivity（`Morrow/WatchSync.swift` ⇔ `MorrowWatch/WatchAlarmStore.swift`）。iPhone→Watchは application context の `alarms`（予約中の全件）、Watch→iPhoneは application context の `armedId`・`armedAt` と user info の `cancel`。鍵は `check-consistency.mjs` が照合する
- Appleの資料による制約: 予約は36時間先まで・**同時に1件**・実行は最大30分・**予約（`start(at:)`）と取り消し（`invalidate()`）はWatchアプリが前面のときだけ**。そのためiPhoneから届いた予約は、Watchで一度Morrowを開くと振動として予約される（カードと画面に案内を出す）。鳴った後の次の分も開き直しが要る。カードの上限は7日のままで、36時間より先の分は予備の通知だけになる
- **開く手間を1タップにする（#1787）**: 予約を裏で受け取ったら（`WKApplicationDelegate.handle(_ backgroundTasks:)` の `WKWatchConnectivityRefreshBackgroundTask`。受け取りと通知の更新が済んでから完了させ、20秒で手放す）、未予約の近い1件について、Watchのローカル通知（id `morrow-watch-arm-reminder`・カテゴリ `morrow-watch-arm` の「振動で予約」）を出す。36時間より先の分は、その36時間前に出るよう予約する（前面で受け取った回も。その時刻に前面なら通知を出さずに `arm()` が予約する。#1791）。押すと前面で開き `arm()` が予約する。同じ予約（id＋時刻）では出し直さず、予約できた・無くなった・別の予約に変わったら外す。36時間以内の分は前面では出さない。通知が許可されていない回は「出した」と記録せず、許可された時点で予約する。通知の許可はWatchアプリを開いたときに聞く（未決定のときだけ）。背景で起こされる時刻はwatchOSが決めるので、出ない・遅れることがある。開かずに予約する方法が無い理由は `docs/hermes-route.md`「Apple Watchへの通知」
- カードで取り消した・置き換えた予約は、WatchでMorrowを開くまでWatchの予約に残る。カードは「Watchにまだ残っています」と出し、Watchはその時刻に起こされたら最新の一覧（application context）を最大3秒待って読み直し、一覧に無ければ鳴らさずに終える
- 時刻になると `handle(_:)`（アプリが終わっていた場合）か実行枠の開始で `notifyUser(hapticType:repeatHandler:)` を呼び、2秒おきに振動する。アプリが前面でなければシステムのアラーム画面（Stop・Open）が出る。**鳴らさずに終えると警告が出て、以後の予約を止められることがある**
- アプリが一度終わると、予約済みの実行枠をこちらから取り消せない。取り消した予約の時刻に起こされたときは、鳴らさずに終える（警告が出うる）
- iPhoneのローカル通知（#1675）は予備として残る（Watchアプリが無い・予約できなかったときも通知は届く）
- 背景モードは `MorrowWatch-Info.plist` の `WKBackgroundModes: alarm`（スマートアラーム。`smart-alarm` はApp Store Connectがアップロードで断る〔90362〕。#1773）。スマートアラームは本来「睡眠からの目覚まし」用途。内部テスト（TestFlight）は審査の対象外で、外部公開時の扱いは未確認
- **実機の確認（未実施）**: iPhoneのカードで10分後を予約し、Watchを下ろしたまま待つ → Watchに「振動の予約」の通知が出て、押すとMorrowが開き「振動で予約済み」になる（#1787）／Watchアプリの「1分後に試す」で、手首を下ろしたまま1分後に振動が始まり、Stopを押すまで続く／iPhoneのカードで3分後を予約 → WatchでMorrowを開く → 「振動で予約済み」になり、カードにも「Watchで振動」が出る／Watchで取り消すとiPhoneの予備の通知も消える

### Apple Watchでのメール通知（#1795）

Morrowの通知はiPhoneへ送るだけで、**WatchへはOSの転送に任せる**（サーバーからWatchへ直接送らない。二重になりうる）。Watchに出るのはiPhoneがロック中などで、Watchを装着してロック解除しているときだけ。iPhoneのWatchアプリ →「通知」のMorrowのミラーリングがオフでも出ない。

- Watchアプリは、予約の促し通知（`morrow-watch-arm-reminder`）以外を、前面でもバナーと音で出す。タップすると題名・本文・時刻のシートを出す（保存しない。振動が鳴っている間は出さない）
- **実機の確認（未実施）**: iPhoneをロックした状態でメールの通知が届く → Watchに件名の通知が出る → タップするとWatchのMorrowに同じ内容が出る／Watchのアプリを開いたまま届いてもバナーが出る
- 署名: App IDはCIの `-allowProvisioningUpdates` で自動登録される想定。通らなければApple Developerで `com.gucchii.morrow.watchkitapp` を登録する（人の作業）

### Watchのスマートスタックのウィジェット（#1794）

`MorrowWatchWidget/`（Widget Extension。Bundle ID `com.gucchii.morrow.watchkitapp.Widget`・`accessoryRectangular`）。次に鳴るアラームの日時・ラベル・状態と、ほか何件かを出す。

- 対象はWatch向けの予約と、iPhoneのアラーム（AlarmKit。タイマーは除く）。iPhoneの分は別の鍵 `phoneAlarms` で渡し、Watchでは予約しない。AlarmKitはラベルを返さないので、予約時に端末の `UserDefaults` に控える（それより前の分は「アラーム」）
- WatchアプリがWatch上のApp Group（`MorrowWatchShared/AlarmSnapshot.swift`）へ一覧を書き、変わった回だけウィジェットの更新を頼む。サーバーへは問い合わせない。iPhoneの変更は届くまで遅れることがある
- 押すとWatchのMorrowが開き、未予約のWatch向けの分は予約される。鳴る1時間前から関連度を上げる（並び順はwatchOSが決める）
- 署名: `com.gucchii.morrow.watchkitapp.Widget` のApp IDとApp Groupは `-allowProvisioningUpdates` の自動登録を想定。通らなければApple Developerで登録する（人の作業）
- **実機の確認（未実施）**: Watchの文字盤でクラウンを回してスマートスタックを開き、長押し→「＋」→Morrow「アラーム」を追加 → 予約なしで「予約はありません」／iPhoneのカードでアラームを予約 → 「iPhoneで鳴ります」／Watch向けに予約 → 「タップして振動を予約」、押すと「予約済み」／取り消すと消える

### チャットの画像添付（#1157）

チャットの添付ボタン（`<input type="file" accept="image/*">`）は、WKWebViewではiOS標準の「写真ライブラリ／写真を撮る／ファイル」の選択になる。**撮影にはビルド設定の `INFOPLIST_KEY_NSCameraUsageDescription` が要る**（無いと撮影を選んだ時点でアプリが落ちる）ので足した。Swiftの変更は無い。写真ライブラリの選択は利用目的を要しない。実機での確認はMacで本人が行う。

### 位置情報（#587。現在地の天気は#867で削除）

現在地の天気は天気ページ（`/weather`）が、開いたときに `navigator.geolocation` で1回だけ取る（#882。ダッシュボードの「現在地」バッジは#867で削除済み）。ビルド設定の `INFOPLIST_KEY_NSLocationWhenInUseUsageDescription`（利用目的）とWKUIDelegateの許可（#641）を使う。

**#1087から、殻では端末の位置情報（CoreLocation）で取る**（`LocationProvider.swift`）。WKWebViewの `navigator.geolocation` はWebKitの確認（iOS 27未満では開くたび）を挟み、取れないことがあったため。殻は `WKScriptMessageHandlerWithReply` の口 `morrowLocation` をMorrowのオリジンのメインフレームにだけ答え、`{ status: "ok", latitude, longitude }`／`denied`／`failed` を返す（`{ query: "permission" }` は許可を求めずに状態だけ）。1回取るだけで追跡しない・保存しない（5分以内に取れた位置は使い回す・10秒で諦める）。Web側は `src/lib/geolocation.ts` の `locateOnce()` を通し、口が無い（ブラウザ・古い殻）・答えが読めないときは `navigator.geolocation` へ落とす。天気ページ・雨雲レーダー・チャット（天気の質問）が使う。**口の名前・返す形を変えるときは両方を揃える**（`test/geolocation.test.ts` が名前の一致を見る）

### オフライン表示について

WKWebView では Service Worker を使えないので、殻が「最後に見た画面」を自分で持ちます（#643。`PageCache.swift`・`CachedPageView.swift`）。

- 読み込みが終わった画面（と、アプリが裏へ回るとき開いていた画面）のDOMを、スクリプトを除きCSSを1つの `<style>` にまとめた読み取り専用のHTMLにして、端末の Application Support に保存する（パス＋クエリごと・最大30画面・3日で失効・バックアップ除外）。`/login`・`/auth`・`/api` は保存しない
- 接続できない（圏外・5xx）ときは、再試行の画面の代わりにその画面の保存済みを出し、下端（下部ナビの上）に「いつの内容か」と再読み込みの小さな表示を浮かせる。保存が無い画面は従来どおり再試行の画面
- 読み込みが4秒で終わらないときは、保存済みを先に出し、本物が着いたら差し替える（同じ位置に「読み込み中」を出す）
- 状態の表示は画面の上に積まない（#1235）。上に置くとWebのヘッダーが押し下げられ、切り替わりで画面がずれる。下の余白は下部ナビの寸法（`mobile-tab-bar.tsx`）に合わせているので、ナビの高さ・位置を変えたら `CachedPageView.swift` も直す
- 保存済みの画面では入力欄（チャット・メール本文）を出さない（#1544。読み取り専用で使えず、状態の表示と重なる）。表示のときに `.mobile-tab-pad-form` を隠すので、`chat-composer.tsx` のクラス名を変えたら `CachedPageView.swift` も直す（`check-consistency.mjs` が照合する）
- **メインフレームが `/login` へ着いた・`/auth/signout` へ向かったときに全削除する**。ログアウト・許可の取り消し・別アカウントへの切り替えは必ず `/login` を経由するので、保存した内容が別の利用者や取り消し後に出ない
- 保存済みの画面は読み取り専用（スクリプトを動かさない）。リンクを押すと、移動先に保存があれば即座にそちらへ切り替え（#959。読み込み中でも下のタブで画面を切り替えられる）、本読み込みも続けて着いたら入れ替わる。繋がらなければ移動先の保存済みのまま。画像・フォントは保存しない

## 実機確認（本人がMacとiPhoneで行う。未実施）

PRのマージとTestFlight確認は別です。**この表が埋まるまで #441 の要件は満たしたことになりません。**

| 項目 | 結果（ビルド番号・バージョン） |
|---|---|
| Xcodeでビルドでき、Morrowの名称・アイコンでiPhoneに起動する | 未確認 |
| 許可アカウントでログインしてアプリに戻れる／取消・許可外アカウントは履歴を出さず再試行できる | 未確認 |
| Webの既存会話を読め、iOSから送った発言・返答がWebにも残る | 未確認 |
| 完全終了して開き直してもログイン・会話が復元される／ログアウトで再ログインへ誘導される | 未確認 |
| 日本語入力・変換確定（意図せず送信しない）・送信・返答表示 | 未確認 |
| キーボード表示中に入力欄と最新の会話が使える | 3.12.1（202610031350）: NG（入力欄が隠れる。#476で対応） |
| 機内モードで再試行画面が出て、戻すと自動で読み込まれる | 未確認 |
| Safari・PWA・PCの既存ログイン・会話・通知が今までどおり動く（アプリのログインでSafari側がログアウトされない） | 未確認 |
| TestFlightから初回インストールでき、上記が通る | 未確認 |
| 音声バー（マイク）が出るか・動くか | 3.12.1（202610031350）: NG（出るが、利用目的の宣言とWebViewの許可が無く使えない。#477で対応）。音声バーは#574で廃止 |
| チャットの音声入力（マイク）で聞き取れる・2回目以降も聞き取れる・裏へ回すと止まる（#1313） | 未確認（iOS 26以降とiOS 18〜25で見る） |

## Apple Watchの文字盤の天気（#1796）

`MorrowWatchWidget/`（watchOSのWidget Extension。Bundle ID `com.gucchii.morrow.watchkitapp.Widget`。次のアラームのウィジェット〔#1794〕と同じ拡張）の `WatchWeatherWidget.swift`。文字盤の丸型・角・横長（横長はスマートスタックにも）に天気と雨の見通しを出す。地点は「現在地」か「自宅」（watchOS 11は候補からしか選べないため固定の2つ）。

- 値はiPhoneのウィジェットと同じ `POST /api/widget/weather` をWatchが直接取る。取得・型・整形は `MorrowWeather/`（iPhoneのウィジェットと共通）
- 認証はウィジェット用トークン。iPhoneの本体が `WatchSync` の application context（`widgetToken`・`widgetOwner`。予約の `alarms` と同じ辞書）で渡し、WatchアプリがWatchのキーチェーンへ置く。ログアウトは空のトークンを送って消させる。**Watchが受け取るまでは残る**（許可の判定はサーバーが毎回行い、30日で切れる）
- 現在地はWatchアプリで位置の許可が要る（開いたときに聞く）。取れないときは自宅の天気になる
- 押すとWatchのMorrowが開く（iPhoneは開けない）
- **実機の確認（未実施）**: 新しいビルドを入れ、iPhoneのMorrowをログインした状態で開く → WatchでMorrowを1回開いて位置と通知を許可 → 文字盤の編集で3つの形に「天気」を置き、地点・雨の見通し・単色の文字盤での見え方を確かめる → iPhoneでログアウトし、しばらくして「iPhoneのアプリを開くと天気が出ます」に変わることを確かめる
- 署名: App IDはCIの `-allowProvisioningUpdates` で自動登録される想定。通らなければApple Developerで `com.gucchii.morrow.watchkitapp.Widget` を登録する（人の作業）

## ウィジェット（#1482）

`MorrowWidget/`（Widget Extension。Bundle ID `com.gucchii.morrow.Widget`）。今の天気を、ホーム画面の小・中・大とロック画面の横長に出す。仕組み・認証は `CLAUDE.md`「ホーム画面・ロック画面のウィジェット」。

- トークンはキーチェーンの共有グループ（`$(AppIdentifierPrefix)com.gucchii.morrow.shared`）で本体から受け取る。**トークンはApp Groupへ置かない**（App Groupを使うのはチャットのウィジェットだけ）
- ビルド確認は `ios/scripts/remote-build-check.sh`（署名なし。ウィジェットも一緒にビルド・埋め込みされる）。**署名・実機はMacで本人が行う**
- **押すとその地点の天気画面が開く**（#1503）。現在地のウィジェットは取得した位置、自宅・登録地点は名前と座標で開く
- **地点はウィジェットごとに選ぶ**（#1491。`MorrowWidget/PlaceIntent.swift`）。長押し→「ウィジェットを編集」の「地点」で、現在地（既定）・自宅・天気画面で登録した地点（`GET /api/widget/places`）から選ぶ。#1491より前に置いたウィジェットは現在地のまま

### 反映後の確認（本人がMacとiPhoneで行う。未実施）

1. TestFlightの新しいビルドを入れ、アプリを開いてログインする（開くとトークンが置かれる）。位置情報は「Appの使用中は許可」にしておく
2. ホーム画面を長押し→「＋」→Morrow「今の天気」を小・中・大で置き、場所・取得時刻・気温・降水量・雨の見通し・注意報/警報が出ることを確かめる。ロック画面にも横長を置く
3. 位置情報をオフにして、自宅の天気（「自宅」と表示）になることを確かめる
4. 機内モードで、前回の値と「◯時の情報」・「警報は取得できません」になることを確かめる
5. アプリでログアウトし、ウィジェットが「アプリを開いてログインすると天気が出ます」に変わることを確かめる
6. タップするとアプリの天気画面が開くことを確かめる
7. ウィジェットを長押し→「ウィジェットを編集」→「地点」で、現在地・自宅・天気画面で登録した地点が並ぶことを確かめる。自宅・登録地点を選ぶと見出しのアイコンと名前が変わり、その地点の天気になる（#1491）
8. 選んだ登録地点を天気画面で削除し、ウィジェットが「地点が見つかりません」に変わることを確かめる
9. CIの署名（`com.gucchii.morrow.Widget` のApp IDの自動登録）が失敗する場合は、Apple Developerで登録する

### 注目のニュース（#1527）

同じExtensionの2つ目のウィジェット（`NewsWidget.swift`。小＝上位2件・中＝上位3件）。選び方はサーバー（`GET /api/widget/news`）が決め、仕組みは `CLAUDE.md`「注目のニュースのウィジェット」。

反映後の確認（本人がiPhoneで行う。未実施）:

1. TestFlightの新しいビルドを入れてアプリを一度開き、ニュース画面の「最近の記事を取得する」で記事を用意する
2. ホーム画面を長押し→「＋」→Morrow「注目のニュース」を小・中で置き、小に2件・中に3件と仕入れ時刻が出ることを確かめる
3. 中の行を押すとその記事の詳細が開き、「一覧へ戻る」で一覧に残ることを確かめる（アプリを終了した状態と起動中の両方）
4. 小を押すとニュースの一覧が開くことを確かめる
5. 機内モードで「◯時の情報」になること、ログアウトでログインの案内に変わることを確かめる

## 初版スコープ外（後続Issue）

ネイティブプッシュ通知・通知からの画面遷移 / 共有メニューから文章・URLを渡す機能 / App Intents・ショートカット・ウィジェット / 音声の読み上げ・常時マイク / TestFlight配布のCI自動化 / App Store公開 / 会話画面のSwift化。

## プッシュ通知（APNs。#475）

WKWebViewにはWeb Pushが無いため、アプリはAPNsで通知を受ける。**送る中身・時刻はサーバーが決める**（朝の見通し・急ぎのお知らせ・先回りの提案・定時のお知らせが `sendPushToUser()` からWeb Pushと並んで届く）。

- 殻（`PushRegistration.swift`）: ログイン後の画面が開けたら通知の許可を1回確認 → デバイストークンを取り、`WebViewModel` が WebView の中から `POST /api/push/apns` へ送る（未ログインの回は次に画面が開けたときにやり直す）。通知を押すと `url`（アプリ内のパスか外部URL）を `AppConfig.notificationTarget()` で検査して開く
- サーバー: `ApnsDevice`（端末ごとに1行）・`src/lib/push/apns.ts`。依存は足さず、Node標準の `http2`・`crypto` でES256のJWTを作る。失効（410など）したトークンはその場で消す
- **環境の区別**: Xcodeから入れるDebugビルドは sandbox、TestFlight・App Store（Release）は production のトークン。`PushRegistration.environment` が送り分ける。Debugで試す端末へはsandboxのAPNsへ送る
- 通知を止めるのはiPhoneの設定アプリ（アプリ内の設定画面は状態と「試しに送る」だけ）

### 手作業（本人の操作）

1. Apple Developer の Identifiers で `com.gucchii.morrow` に **Push Notifications** を有効にする（CIのクラウド署名で自動更新されない場合）
2. Keys で **APNs認証キー（.p8）** を作る（App Store Connect APIキーとは別物）。Key ID・Team ID（`6AA3WFTR94`）・.p8は1Passwordの `apps/AppStoreConnect` の「Apple Push Notification service (APNs)」セクションに `apns-key-id`・`apns-team-id`・`apns-auth-key`（`AuthKey_XXXX.p8` の中身をbase64で1行）として登録し、`scripts/sync-github-secrets.sh` で同期してデプロイ
3. 3つのどれかが欠けるとAPNsの経路ごと無効（Web Pushだけが動く）。設定画面のアプリ内表示にもその旨が出る
4. 実機（TestFlight）で通知の許可 → 設定画面の「試しに送る」で受信を確かめる。**subpcには Xcode が無いので、受信確認は Mac・実機で行う**

## アプリアイコンのバッジ（#1144）

WKWebViewには Badging API が無いので、殻が `BadgeProvider.swift` の口 `morrowBadge`（`WKScriptMessageHandlerWithReply`）で `UNUserNotificationCenter.setBadgeCount` を呼ぶ。Webからは `postMessage({ count })`（0で消す）。Morrowのオリジンのメインフレームにだけ答える。通知の許可（`.badge`）が前提で、無ければOSが表示しない。Web側は `src/lib/app-badge.ts`（口が無ければ `navigator.setAppBadge`）で、未読メール件数を `AppBadgeSync` が開いたとき・戻ったとき・1分ごとに合わせる。閉じている間はサーバーがバッジだけのAPNs通知で合わせる（#1729。`src/lib/mail/badge-push.ts`。殻の変更は無い）。**口の名前を変えるときは両方を揃える**（`test/app-badge.test.ts`）。設定の正は `User.appBadgeEnabled`（設定画面のスイッチ）。

### チャットのウィジェット

ホーム画面で「チャット」の小・中サイズを追加すると、アプリで表示した直近の返信と入力への入口が表示されます。押すとアプリのチャットが開きます。ロック画面の横長サイズは本文を表示せず、チャットを開く入口になります。返信はホーム画面で他の人にも見える可能性があります。ログアウトすると共有した返信は消去されます。

本体と拡張のApp Group `group.com.gucchii.morrow.widget` を署名に含めてビルドし、実機またはシミュレータにインストールしてください。ログイン後にチャットで返信を受け取り、ホーム画面へ小・中サイズを追加して表示とタップ後の遷移を確認します。ロック画面にも横長サイズを追加し、本文が出ないこととタップ後の遷移を確認します。ログアウト後に表示が消えることも確認します。更新の時刻はiOSが決めます。
