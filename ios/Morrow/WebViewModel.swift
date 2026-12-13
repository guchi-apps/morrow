import Combine
import Network
import SwiftUI
import UIKit
import WebKit

/// Web版を開く WKWebView と、その読み込み状態を持つ。
final class WebViewModel: NSObject, ObservableObject {
    @Published private(set) var failure: LoadFailure?
    @Published private(set) var isRetrying = false
    /// 接続できない・読み込みが遅いときに出す、保存済みの画面（#643）
    @Published private(set) var cachedPage: CachedPage?

    let webView: WKWebView

    private let auth = NativeAuth()
    /// チャットの音声入力の口（#1313。`SpeechProvider.swift`）
    private let speech = SpeechBridge()
    private let pathMonitor = NWPathMonitor()
    private var isNetworkAvailable = true
    private var hasStarted = false
    /// 起動前に届いたUniversal Linkの行き先（`startIfNeeded()` が最初に開く）
    private var pendingLink: URL?
    /// 最後に開こうとしたメインフレームのURL。読み込みに失敗すると `webView.url` は
    /// 直前に表示できていた画面のままなので、再試行はこちらを開き直す
    private var lastRequestedURL: URL?
    /// サーバーへ送り終えたデバイストークン（APNs。#475）。起動ごとに1回送れば足りる
    private var uploadedPushToken: String?
    private var isUploadingPushToken = false
    /// 読み込みが遅いときに保存済みを先出しするための待ち（#643）
    private var slowTask: Task<Void, Never>?
    private var isRefreshingWidgetToken = false
    /// 保存中の添付の置き場所（#1101。WKDownload ごと）
    fileprivate var pendingDownloads: [ObjectIdentifier: URL] = [:]

    /// 読み込みがこの秒数で終わらなければ、保存済みの画面を先に出す
    private static let slowThreshold: Duration = .seconds(4)

    /// 再読み込みが要る状態か（接続できない画面か、保存済みを代わりに出している）
    var needsRetry: Bool { failure != nil || cachedPage?.mode == .unreachable }

    override init() {
        let configuration = WKWebViewConfiguration()
        // Cookie・localStorage（Supabaseのセッション）を端末に残し、再起動後もログインを保つ
        configuration.websiteDataStore = .default()
        configuration.applicationNameForUserAgent = AppConfig.userAgentApplicationName
        // 現在地を端末の位置情報から返す口（#1087。`LocationProvider.swift`）。ページのJSの世界にだけ出す
        configuration.userContentController.addScriptMessageHandler(
            LocationBridge(), contentWorld: .page, name: LocationBridge.handlerName
        )

        // アプリアイコンのバッジを件数にする口（#1144。`BadgeProvider.swift`）
        configuration.userContentController.addScriptMessageHandler(
            BadgeBridge(), contentWorld: .page, name: BadgeBridge.handlerName
        )

        // チャットの音声入力（#1313。`SpeechProvider.swift`）。途中経過は `speech.webView` へイベントで返す
        configuration.userContentController.addScriptMessageHandler(
            speech, contentWorld: .page, name: SpeechBridge.handlerName
        )

        // チャットのアラームカード（#1646。`AlarmProvider.swift`）。AlarmKit（iOS 26以降）で1回限りのアラームを予約する
        configuration.userContentController.addScriptMessageHandler(
            AlarmBridge(), contentWorld: .page, name: AlarmBridge.handlerName
        )

        configuration.userContentController.addScriptMessageHandler(
            ChatWidgetBridge(), contentWorld: .page, name: ChatWidgetBridge.handlerName
        )

        webView = WKWebView(frame: .zero, configuration: configuration)
        super.init()

        speech.webView = webView
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        // 読み込み前の一瞬に白い面が出ないよう、ヘッダーと同じ色を下地にする
        webView.isOpaque = false
        webView.backgroundColor = UIColor(named: "HeaderBand")
        webView.scrollView.backgroundColor = UIColor(named: "HeaderBand")
    }

    deinit {
        pathMonitor.cancel()
    }

    func startIfNeeded() {
        guard !hasStarted else { return }
        hasStarted = true

        pathMonitor.pathUpdateHandler = { [weak self] path in
            let available = path.status == .satisfied
            DispatchQueue.main.async { self?.networkChanged(available: available) }
        }
        pathMonitor.start(queue: .main)
        load(pendingLink ?? AppConfig.baseURL)
        pendingLink = nil

        let push = PushRegistration.shared
        push.openHandler = { [weak self] target in self?.openNotificationTarget(target) }
        push.tokenHandler = { [weak self] in
            Task { @MainActor in await self?.uploadPushTokenIfNeeded() }
        }
    }

    /// Universal Links（#619）で渡されたURLを開く。アプリのオリジンのURLだけで、制御文字を含む値は捨てる
    func openUniversalLink(_ url: URL) {
        guard AppConfig.isAppURL(url), AppConfig.notificationTarget(url.absoluteString) != nil else { return }
        if hasStarted { load(url) } else { pendingLink = url }
    }

    /// 聞き取り中ならすぐやめる（画面が裏へ回ったとき。iOSは裏でマイクを使い続けさせない）
    func stopSpeech() {
        speech.cancel()
    }

    func retry() {
        isRetrying = true
        load(lastRequestedURL ?? AppConfig.baseURL)
    }

    private func load(_ url: URL) {
        lastRequestedURL = url
        webView.load(URLRequest(url: url))
    }

    /// アプリ内の相対パスを開く（絶対URL・他オリジンは無視して起動画面へ）
    private func loadAppPath(_ path: String) {
        guard let url = URL(string: path, relativeTo: AppConfig.baseURL)?.absoluteURL, AppConfig.isAppURL(url) else {
            load(AppConfig.baseURL)
            return
        }
        load(url)
    }

    private func networkChanged(available: Bool) {
        let recovered = available && !isNetworkAvailable
        isNetworkAvailable = available
        if recovered, failure == .offline || cachedPage?.mode == .unreachable { retry() }
    }

    private func fail(with error: Error) {
        let nsError = error as NSError
        // 別の読み込みに置き換わった・レスポンスを見て自分で止めた（5xx）場合は失敗扱いにしない
        if nsError.domain == NSURLErrorDomain, nsError.code == NSURLErrorCancelled { return }
        if nsError.domain == "WebKitErrorDomain", nsError.code == 102 { return }

        isRetrying = false
        slowTask?.cancel()
        if showCachedPage(for: lastRequestedURL, mode: .unreachable) { return }
        cachedPage = nil
        let offlineCodes: Set<Int> = [
            NSURLErrorNotConnectedToInternet,
            NSURLErrorNetworkConnectionLost,
            NSURLErrorDataNotAllowed,
            NSURLErrorInternationalRoamingOff,
        ]
        if !isNetworkAvailable || (nsError.domain == NSURLErrorDomain && offlineCodes.contains(nsError.code)) {
            failure = .offline
        } else {
            failure = .server(status: nil)
        }
    }

    /// 保存済みの画面を出す。保存が無い（期限切れ・対象外）なら false
    @discardableResult
    private func showCachedPage(for url: URL?, mode: CachedPage.Mode) -> Bool {
        guard let url, let key = PageCache.key(for: url), let entry = PageCache.load(for: url) else { return false }
        failure = nil
        cachedPage = CachedPage(key: key, html: entry.html, savedAt: entry.savedAt, mode: mode)
        return true
    }

    /// 本読み込みが終わらないまま一定時間が過ぎたら、保存済みを先に出す
    private func scheduleSlowFallback(for url: URL) {
        slowTask?.cancel()
        guard PageCache.key(for: url) != nil else { return }
        slowTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: Self.slowThreshold)
            guard !Task.isCancelled, let self, self.webView.isLoading, self.lastRequestedURL == url else { return }
            self.showCachedPage(for: url, mode: .slow)
        }
    }

    /// 保存済みの画面内のリンク。アプリの画面なら通常どおり読み込む（繋がらなければ、その画面の保存済みへ移る）
    func openFromCache(_ url: URL) {
        if AppConfig.isAppURL(url) {
            // 本物が着くまで元の画面のまま動かないと、押しても反応が無いように見える（#959）。
            // 行き先の保存があれば先にそちらへ切り替える（帯の状態は今のまま。本読み込みは続けて、着いたら入れ替わる）
            if let mode = cachedPage?.mode {
                showCachedPage(for: url, mode: mode)
            }
            load(url)
        } else {
            openExternally(url)
        }
    }

    /// 開いている画面を保存する。アプリが裏へ回るとき（クライアント側の遷移で開いた画面も拾う）と、読み込み完了時
    func saveSnapshotIfPossible() {
        guard cachedPage == nil, failure == nil, !webView.isLoading,
              let url = webView.url, PageCache.key(for: url) != nil
        else { return }
        Task { @MainActor in
            let value = try? await webView.evaluateJavaScript(Self.snapshotScript)
            // 中身が空に近い（読み込み途中・エラー画面）もの、Webが取得中と示した画面は残さない
            guard let html = value as? String, html.count > 1000 else { return }
            PageCache.save(html: html, for: url)
        }
    }

    /// スクリプトを除き、読み込んだCSSを1つの `<style>` にまとめた読み取り専用のHTMLを作る
    private static let snapshotScript = """
    (() => {
      if (document.querySelector('[data-snapshot-pending]')) return null;
      const css = [];
      for (const sheet of document.styleSheets) {
        try { for (const rule of sheet.cssRules) css.push(rule.cssText); } catch (e) {}
      }
      const root = document.documentElement.cloneNode(true);
      root.querySelectorAll('script, noscript, iframe, link[rel=stylesheet], link[rel=preload], link[rel=modulepreload], link[rel=prefetch]')
        .forEach((node) => node.remove());
      const style = document.createElement('style');
      style.textContent = css.join('\\n');
      (root.querySelector('head') || root).appendChild(style);
      return '<!DOCTYPE html>' + root.outerHTML;
    })()
    """

    private func openExternally(_ url: URL) {
        guard AppConfig.canOpenExternally(url) else { return }
        // Asset Managerは専用のiOSアプリへ渡す（#744）。入っていない・開けないときは従来どおりSafari
        if let appURL = AppConfig.assetManagerAppURL(for: url) {
            UIApplication.shared.open(appURL, options: [:]) { success in
                if !success { UIApplication.shared.open(url) }
            }
            return
        }
        UIApplication.shared.open(url)
    }

    /// 通知を押したときの遷移。アプリ内の画面は同じWebViewで、外部のURLはSafari等で開く
    fileprivate func openNotificationTarget(_ raw: String) {
        guard let url = AppConfig.notificationTarget(raw) else { return }
        if AppConfig.isAppURL(url) {
            load(url)
        } else {
            openExternally(url)
        }
    }
}

// MARK: - 通知（APNs。#475）

extension WebViewModel {
    /// ログイン後の画面が開けたら、通知の許可確認とトークンの送信を行う。
    /// ログイン画面では許可を求めない（何のアプリか分からないうちに許可を迫らない）
    fileprivate func pushCheckpoint() {
        guard let url = webView.url, AppConfig.isAppURL(url), !url.path.hasPrefix("/login") else { return }
        PushRegistration.shared.startIfNeeded()
        Task { await uploadPushTokenIfNeeded() }
    }

    /// トークンを、WebViewの中（ログインCookieが届く側）から `/api/push/apns` へ送る。
    /// 未ログイン（401）の回は送り済みにせず、次に画面が開けたときにやり直す
    @MainActor
    fileprivate func uploadPushTokenIfNeeded() async {
        guard
            let token = PushRegistration.shared.token,
            token != uploadedPushToken,
            !isUploadingPushToken,
            let url = webView.url, AppConfig.isAppURL(url), !url.path.hasPrefix("/login")
        else { return }

        isUploadingPushToken = true
        defer { isUploadingPushToken = false }

        let script = """
        const response = await fetch('/api/push/apns', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ token: token, environment: environment })
        });
        return { status: response.status };
        """
        let value = try? await webView.callAsyncJavaScript(
            script,
            arguments: ["token": token, "environment": PushRegistration.environment],
            contentWorld: .page
        )
        if (value as? [String: Any])?["status"] as? Int == 200 {
            uploadedPushToken = token
        }
    }
}

// MARK: - 認証シートとの往復（ログイン）

extension WebViewModel {
    /// WebViewが横取りした遷移を、認証シートで行う。Web側のリンクは素の `<a>` のまま
    fileprivate func handle(_ route: InterceptedRoute) {
        switch route {
        case .login(let next):
            startLogin(next: next)
        }
    }

    /// Googleログイン。認証シートで `/auth/native/start` を開き、Google → Supabase → サーバーの
    /// `/auth/callback` と進んで、`morrow://auth-callback?code=<引き継ぎコード>` で戻る。
    /// コードは一度限り・60秒で、ここで持つ `verifier` が無ければ消費できない
    private func startLogin(next: String?) {
        let pkce = PKCEPair()
        var components = URLComponents(
            url: AppConfig.baseURL.appending(path: "auth/native/start"),
            resolvingAgainstBaseURL: false
        )
        components?.queryItems = [URLQueryItem(name: "challenge", value: pkce.challenge)]
        if let next { components?.queryItems?.append(URLQueryItem(name: "next", value: next)) }
        guard let url = components?.url else { return }

        auth.start(url: url) { [weak self] result in
            guard let self else { return }
            switch result {
            case .callback(let callbackURL):
                Task { await self.finishLogin(callbackURL: callbackURL, verifier: pkce.verifier) }
            case .failed:
                self.loadAppPath("/login?error=auth_failed")
            case .cancelled:
                break
            }
        }
    }

    private func finishLogin(callbackURL: URL, verifier: String) async {
        guard
            callbackURL.scheme == AppConfig.authCallbackScheme,
            callbackURL.host == "auth-callback",
            let items = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false)?.queryItems
        else {
            loadAppPath("/login?error=auth_failed")
            return
        }

        if items.first(where: { $0.name == "error" })?.value == "not_allowed" {
            loadAppPath("/login?error=not_allowed")
            return
        }
        guard let code = items.first(where: { $0.name == "code" })?.value, !code.isEmpty else {
            loadAppPath("/login?error=auth_failed")
            return
        }

        // WebViewの中（ログインCookieが届く側）で消費する。コードとverifierはURLではなく本文で送る
        let script = """
        const response = await fetch('/auth/native/consume', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ code: code, verifier: verifier })
        });
        if (!response.ok) { return { status: response.status }; }
        const body = await response.json();
        return { status: response.status, next: body.next };
        """
        let value = try? await webView.callAsyncJavaScript(
            script,
            arguments: ["code": code, "verifier": verifier],
            contentWorld: .page
        )
        let dictionary = value as? [String: Any]
        let status = dictionary?["status"] as? Int

        if status == 200, let next = dictionary?["next"] as? String {
            loadAppPath(next)
        } else if status == 403 {
            loadAppPath("/login?error=not_allowed")
        } else {
            loadAppPath("/login?error=auth_failed")
        }
    }
}

// MARK: - 読み込み

extension WebViewModel: WKNavigationDelegate {
    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction
    ) async -> WKNavigationActionPolicy {
        guard let url = navigationAction.request.url else { return .cancel }

        if ["about", "blob", "data"].contains(url.scheme ?? "") { return .allow }

        let isMainFrame = navigationAction.targetFrame?.isMainFrame ?? true

        // メールの添付の保存（#1101）。画面の読み込みとして扱わない（遅延時の保存済み画面の先出しを走らせない）
        if AppConfig.isAppURL(url), navigationAction.shouldPerformDownload || Self.isAttachmentDownload(url) {
            return .download
        }

        // ログインの開始は、WebViewの中では行わず認証シートへ渡す
        if isMainFrame, let route = InterceptedRoute.classify(url) {
            handle(route)
            return .cancel
        }

        if AppConfig.isAppURL(url) {
            if isMainFrame {
                lastRequestedURL = url
                // ログイン画面へ着く・ログアウトする＝セッションが替わるので、保存した画面は残さない
                if url.path.hasPrefix("/login") || url.path == "/auth/signout" {
                    slowTask?.cancel()
                    PageCache.clearAll()
                    // ウィジェットのトークンも消す（ログアウト・取り消し・別アカウントでウィジェットに天気を残さない。#1482）
                    WidgetToken.remove()
                    ChatWidgetBridge.clear()
                    cachedPage = nil
                } else {
                    scheduleSlowFallback(for: url)
                }
            }
            return .allow
        }
        // 埋め込み（iframe）はそのまま。画面ごと他のサイトへ移るものはSafari等で開く
        if !isMainFrame { return .allow }
        openExternally(url)
        return .cancel
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationResponse: WKNavigationResponse
    ) async -> WKNavigationResponsePolicy {
        // Apache の 502/503（バックエンドの再起動中など）を、素のエラーページのまま見せない
        if navigationResponse.isForMainFrame,
           let response = navigationResponse.response as? HTTPURLResponse,
           response.statusCode >= 500 {
            isRetrying = false
            slowTask?.cancel()
            if !showCachedPage(for: lastRequestedURL, mode: .unreachable) {
                cachedPage = nil
                failure = .server(status: response.statusCode)
            }
            return .cancel
        }
        // `Content-Disposition: attachment` の応答（メールの添付。#1101）は表示せず保存へ回す
        if let response = navigationResponse.response as? HTTPURLResponse,
           response.statusCode == 200,
           let disposition = response.value(forHTTPHeaderField: "Content-Disposition"),
           disposition.lowercased().hasPrefix("attachment") {
            return .download
        }
        return .allow
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        isRetrying = false
        failure = nil
        slowTask?.cancel()
        cachedPage = nil
        if let url = webView.url, url.path.hasPrefix("/login") {
            PageCache.clearAll()
        } else {
            saveSnapshotIfPossible()
            refreshWidgetToken()
        }
        pushCheckpoint()
    }

    /// ログイン中のページから、ウィジェット用のトークンを発行してキーチェーンへ置く（#1482）。
    /// 開くたびに発行し直す（最短30分おき）。失敗しても何もしない（ウィジェットは前のトークンのまま）
    func refreshWidgetToken() {
        guard !isRefreshingWidgetToken, WidgetToken.shouldRefresh(),
              let url = webView.url, AppConfig.isAppURL(url), !url.path.hasPrefix("/login")
        else { return }
        // 発行の印は成功してから付ける。先に付けると一時的な通信失敗でも30分は再試行されない（#1490）。
        // 重複発行は実行中の旗で防ぐ
        isRefreshingWidgetToken = true
        Task { @MainActor in
            defer { isRefreshingWidgetToken = false }
            let script = """
            const response = await fetch('/api/widget/token', { method: 'POST', credentials: 'same-origin' });
            if (!response.ok) return null;
            const body = await response.json();
            return { token: body.token, owner: body.owner };
            """
            let value = try? await webView.callAsyncJavaScript(
                script, arguments: [:], in: nil, contentWorld: .defaultClient
            )
            if let dict = value as? [String: Any],
               let token = dict["token"] as? String, let owner = dict["owner"] as? String {
                WidgetToken.save(token: token, owner: owner)
                WidgetToken.markRefreshed()
                _ = try? await webView.evaluateJavaScript("window.dispatchEvent(new Event('morrow-widget-token'))")
            }
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        fail(with: error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        fail(with: error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // メモリ不足などでWebの描画プロセスが落ちると、白い画面のまま戻らない
        load(lastRequestedURL ?? AppConfig.baseURL)
    }
}

// MARK: - 新しいウインドウ・ダイアログ

extension WebViewModel: WKUIDelegate {
    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        // target="_blank" のリンク。アプリの画面なら同じWebViewで、外部ならSafari等で開く
        if let url = navigationAction.request.url {
            if let route = InterceptedRoute.classify(url) {
                handle(route)
            } else if AppConfig.isAppURL(url) {
                load(url)
            } else {
                openExternally(url)
            }
        }
        return nil
    }

    /// マイク・カメラの要求（Web Speech API・`getUserMedia`）。Morrow自身のオリジンにだけ許可し、
    /// 他のオリジンは拒否する。許可してもOSのマイク許可（初回のダイアログ）は別に出る
    func webView(
        _ webView: WKWebView,
        requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo,
        type: WKMediaCaptureType
    ) async -> WKPermissionDecision {
        guard type == .microphone,
              origin.protocol == AppConfig.baseURL.scheme,
              origin.host == AppConfig.baseURL.host
        else { return .deny }
        return .grant
    }

    /// 位置情報の要求（現在地の天気。#641）。Morrow自身のオリジンにだけ許可し、他は拒否する。
    /// 許可してもOSの位置許可（「Appを使用中は許可」）は別に効く。このデリゲートはiOS 27以降なので、
    /// それより前のOSでは従来どおりWebKitの既定の確認になる
    @available(iOS 27.0, *)
    func webView(
        _ webView: WKWebView,
        requestGeolocationPermissionFor origin: WKSecurityOrigin,
        initiatedBy frame: WKFrameInfo
    ) async -> WKPermissionDecision {
        guard origin.protocol == AppConfig.baseURL.scheme,
              origin.host == AppConfig.baseURL.host
        else { return .deny }
        return .grant
    }

    /// `window.confirm()`（削除の確認など）。UIDelegateで実装しないと常に false が返り、実行できない
    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo
    ) async -> Bool {
        await withCheckedContinuation { continuation in
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "キャンセル", style: .cancel) { _ in continuation.resume(returning: false) })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in continuation.resume(returning: true) })
            guard present(alert) else { return continuation.resume(returning: false) }
        }
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo
    ) async {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in continuation.resume() })
            guard present(alert) else { return continuation.resume() }
        }
    }

    private func present(_ controller: UIViewController) -> Bool {
        guard var top = webView.window?.rootViewController else { return false }
        while let presented = top.presentedViewController { top = presented }
        top.present(controller, animated: true)
        return true
    }
}

// MARK: - 添付ファイルの保存（#1101）

extension WebViewModel: WKDownloadDelegate {
    /// メールの添付の保存の口（`/api/mail/attachments/<id>/<aid>?mode=download`）か
    fileprivate static func isAttachmentDownload(_ url: URL) -> Bool {
        guard url.path.hasPrefix("/api/mail/attachments/"),
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
        else { return false }
        return items.contains { $0.name == "mode" && $0.value == "download" }
    }

    /// 一時フォルダの、ダウンロードごとの空のフォルダへ置く（同じ名前の前回のファイルと衝突させない）。
    /// 名前はサーバーが付けた `Content-Disposition` の名前で、パスの区切りはWebKitが落とす
    func download(
        _ download: WKDownload,
        decideDestinationUsing response: URLResponse,
        suggestedFilename: String
    ) async -> URL? {
        let folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("MailAttachments", isDirectory: true)
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        } catch {
            return nil
        }
        let name = (suggestedFilename as NSString).lastPathComponent
        let destination = folder.appendingPathComponent(name.isEmpty ? "attachment" : name)
        pendingDownloads[ObjectIdentifier(download)] = destination
        return destination
    }

    /// 保存し終えたら共有シートを開く（「ファイルに保存」「画像を保存」などは利用者が選ぶ）
    func downloadDidFinish(_ download: WKDownload) {
        guard let file = pendingDownloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        sheet.completionWithItemsHandler = { _, _, _, _ in
            try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
        }
        // iPadでは吹き出しの出どころが要る
        sheet.popoverPresentationController?.sourceView = webView
        sheet.popoverPresentationController?.sourceRect = CGRect(x: webView.bounds.midX, y: webView.bounds.midY, width: 0, height: 0)
        sheet.popoverPresentationController?.permittedArrowDirections = []
        if !present(sheet) {
            try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if let file = pendingDownloads.removeValue(forKey: ObjectIdentifier(download)) {
            try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
        }
        let alert = UIAlertController(title: nil, message: "ファイルを保存できませんでした。時間をおいてやり直してください。", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        _ = present(alert)
    }
}

/// SwiftUI に WKWebView を置くための入れ物。WebView 本体は WebViewModel が持ち続ける
struct WebViewContainer: UIViewRepresentable {
    let webView: WKWebView

    func makeUIView(context: Context) -> WKWebView { webView }

    func updateUIView(_ webView: WKWebView, context: Context) {}
}
