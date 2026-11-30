import AVFoundation
import Speech
import WebKit

/// チャットの入力欄の音声入力（#1313）。話した内容を文字にしてWebへ返す口。
/// iOS 26以降はAppleの端末内モデル（SpeechAnalyzer / SpeechTranscriber）、モデルが未取り込み・日本語に未対応・
/// iOS 18〜25は従来の SFSpeechRecognizer で聞き取る（端末内で認識できる端末では端末内に限る）。**音声も文字も保存しない・
/// Morrowのサーバーへ送らない**（Webへ返すだけ。文字は利用者が送信したときだけHermesへ渡る）。
///
/// Webからは `window.webkit.messageHandlers.morrowSpeech.postMessage({ action })` で呼ぶ
/// （`src/lib/speech-input.ts`。名前・形を変えるときは両方を揃える）。
/// - `query`: `{ available }`（聞き取れる端末か。許可は求めない）
/// - `start`: `{ status: "started", id }` か `{ status: "denied" | "unavailable" | "failed" }`
/// - `stop`: 入力を締めて最後の結果を待つ（`end` が届く）。`cancel`: すぐやめる（`end` が届く）
///
/// 途中経過はWebのイベント `morrow-speech`（`detail` は `{ id, type: "text", text }` か `{ id, type: "end", error? }`）で届ける。
/// `text` はその回に聞き取った全文。`error` は `no_speech`（何も聞き取れなかった）・`failed`。
final class SpeechBridge: NSObject, WKScriptMessageHandlerWithReply {
    static let handlerName = "morrowSpeech"
    static let eventName = "morrow-speech"

    weak var webView: WKWebView?
    private let session = SpeechSession()

    override init() {
        super.init()
        session.onEvent = { [weak self] event in self?.send(event) }
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) async -> (Any?, String?) {
        // Morrow自身のオリジンのメインフレームだけに答える（埋め込みの外部ページにマイクを開かせない）
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame,
              origin.protocol == AppConfig.baseURL.scheme,
              origin.host == AppConfig.baseURL.host
        else { return (["status": "denied", "available": false] as [String: Any], nil) }

        let action = (message.body as? [String: Any])?["action"] as? String
        switch action {
        case "query":
            return (["available": SpeechSession.isSupported], nil)
        case "start":
            let (status, id) = await session.start()
            return (["status": status.rawValue, "id": id] as [String: Any], nil)
        case "stop":
            session.stop()
            return (["status": "ok"], nil)
        case "cancel":
            session.cancel()
            return (["status": "ok"], nil)
        default:
            return (["status": "rejected"], nil)
        }
    }

    /// 画面が裏へ回ったときなどに、聞き取りをすぐやめる
    func cancel() {
        session.cancel()
    }

    private func send(_ event: [String: Any]) {
        guard let webView, let url = webView.url, AppConfig.isAppURL(url) else { return }
        webView.callAsyncJavaScript(
            "window.dispatchEvent(new CustomEvent(name, { detail }));",
            arguments: ["name": Self.eventName, "detail": event],
            in: nil,
            in: .page,
            completionHandler: nil
        )
    }
}

/// 1回ぶんの聞き取りの流れ（許可・音声の取り込み・無音と上限での停止）。同時に聞き取るのは1回だけ。
final class SpeechSession {
    enum StartStatus: String {
        case started, denied, unavailable, failed
    }

    static let locale = Locale(identifier: "ja-JP")
    /// 話し始めてから、この秒数だけ新しい文字が来なければ締める
    private static let silenceAfterSpeech: Duration = .seconds(2)
    /// 話し始めるまでの待ち
    private static let silenceBeforeSpeech: Duration = .seconds(8)
    /// 1回の上限
    private static let limit: Duration = .seconds(60)
    /// 締めてから最後の結果を待つ上限（届かなければ今の文字で終える）
    private static let finishGrace: Duration = .seconds(3)

    var onEvent: (([String: Any]) -> Void)?

    private var currentID = 0
    private var engine: SpeechEngine?
    private var lastText = ""
    private var stopping = false
    private var silenceTask: Task<Void, Never>?
    private var limitTask: Task<Void, Never>?
    private var graceTask: Task<Void, Never>?

    /// 日本語を聞き取れる端末か（従来の認識器が日本語を持っていれば足りる）
    static var isSupported: Bool {
        SFSpeechRecognizer(locale: locale) != nil
    }

    func start() async -> (StartStatus, Int) {
        cancel()
        currentID += 1
        let id = currentID
        guard await Self.authorize() else { return (.denied, 0) }
        // 許可を待つ間に次の開始・取り消しが来ていたら、この回はやめる
        guard id == currentID else { return (.failed, 0) }

        var made: SpeechEngine?
        if #available(iOS 26.0, *) {
            made = await ModernSpeechEngine.make(locale: Self.locale)
        }
        if made == nil { made = LegacySpeechEngine(locale: Self.locale) }
        guard let engine = made else { return (.unavailable, 0) }
        guard id == currentID else { return (.failed, 0) }

        engine.onText = { [weak self] text in self?.received(text, id: id) }
        engine.onFinish = { [weak self] failed in self?.finish(id: id, failed: failed) }
        do {
            try Self.activateAudioSession()
            try await engine.start()
        } catch {
            engine.cancel()
            Self.deactivateAudioSession()
            return (.failed, 0)
        }
        guard id == currentID else {
            engine.cancel()
            Self.deactivateAudioSession()
            return (.failed, 0)
        }
        self.engine = engine
        lastText = ""
        stopping = false
        armSilence(Self.silenceBeforeSpeech, id: id)
        limitTask = Task { [weak self] in
            try? await Task.sleep(for: Self.limit)
            guard !Task.isCancelled else { return }
            self?.stop()
        }
        return (.started, id)
    }

    /// 入力を締め、最後の結果を待って終える
    func stop() {
        guard let engine, !stopping else { return }
        stopping = true
        silenceTask?.cancel()
        limitTask?.cancel()
        engine.finishInput()
        let id = currentID
        graceTask = Task { [weak self] in
            try? await Task.sleep(for: Self.finishGrace)
            guard !Task.isCancelled else { return }
            self?.finish(id: id, failed: false)
        }
    }

    /// すぐやめる（聞き取り中でなければ何もしない）
    func cancel() {
        guard engine != nil else { return }
        stopping = true
        finish(id: currentID, failed: false)
    }

    private func received(_ text: String, id: Int) {
        guard id == currentID, engine != nil else { return }
        guard text != lastText else { return }
        lastText = text
        onEvent?(["id": id, "type": "text", "text": text])
        if !stopping { armSilence(Self.silenceAfterSpeech, id: id) }
    }

    private func finish(id: Int, failed: Bool) {
        guard id == currentID, let engine else { return }
        self.engine = nil
        engine.cancel()
        silenceTask?.cancel()
        limitTask?.cancel()
        graceTask?.cancel()
        Self.deactivateAudioSession()

        var event: [String: Any] = ["id": id, "type": "end"]
        if lastText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            // 締めた後に何も無いのは「聞き取れなかった」。締める前に認識器が落ちたのは失敗
            event["error"] = failed && !stopping ? "failed" : "no_speech"
        }
        stopping = false
        onEvent?(event)
    }

    private func armSilence(_ duration: Duration, id: Int) {
        silenceTask?.cancel()
        silenceTask = Task { [weak self] in
            try? await Task.sleep(for: duration)
            guard !Task.isCancelled, self?.currentID == id else { return }
            self?.stop()
        }
    }

    // MARK: 許可と音声セッション

    nonisolated private static func authorize() async -> Bool {
        let status: SFSpeechRecognizerAuthorizationStatus = await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
        }
        guard status == .authorized else { return false }
        return await AVAudioApplication.requestRecordPermission()
    }

    private static func activateAudioSession() throws {
        let audio = AVAudioSession.sharedInstance()
        try audio.setCategory(.record, mode: .measurement, options: .duckOthers)
        try audio.setActive(true, options: .notifyOthersOnDeactivation)
    }

    private static func deactivateAudioSession() {
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}

/// 認識器の違いを隠す。`onText` はその回の全文、`onFinish` は終わったとき（引数は失敗か）。
protocol SpeechEngine: AnyObject {
    var onText: ((String) -> Void)? { get set }
    var onFinish: ((Bool) -> Void)? { get set }
    func start() async throws
    /// 入力を締める（最後の結果の後に `onFinish` が来る）
    func finishInput()
    /// すぐやめる（以後は何も呼ばない）
    func cancel()
}

enum SpeechEngineError: Error {
    case unavailable
}

/// 1回だけ真になる印（音声の変換の入力ブロック用）。音声のスレッドで使うのでメインアクターに縛らない
nonisolated private final class OnceFlag: @unchecked Sendable {
    var used = false
}

// MARK: iOS 18〜25（と、端末内モデルを使えないとき）

final class LegacySpeechEngine: SpeechEngine {
    var onText: ((String) -> Void)?
    var onFinish: ((Bool) -> Void)?

    private let recognizer: SFSpeechRecognizer
    private let request = SFSpeechAudioBufferRecognitionRequest()
    private let audio = AVAudioEngine()
    private var task: SFSpeechRecognitionTask?
    private var tapInstalled = false
    private var done = false

    init?(locale: Locale) {
        guard let recognizer = SFSpeechRecognizer(locale: locale), recognizer.isAvailable else { return nil }
        self.recognizer = recognizer
        request.shouldReportPartialResults = true
        request.addsPunctuation = true
        // 端末内で認識できるなら音声をAppleのサーバーへ送らない（SpeechAnalyzerと揃える）
        if recognizer.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }
    }

    func start() async throws {
        let input = audio.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0 else { throw SpeechEngineError.unavailable }
        input.installTap(onBus: 0, bufferSize: 1024, format: format, block: Self.tap(request))
        tapInstalled = true
        audio.prepare()
        try audio.start()
        task = recognizer.recognitionTask(with: request, resultHandler: Self.handler { [weak self] text, isFinal, failed in
            Task { @MainActor in self?.handle(text: text, isFinal: isFinal, failed: failed) }
        })
    }

    func finishInput() {
        stopAudio()
        request.endAudio()
    }

    func cancel() {
        done = true
        stopAudio()
        task?.cancel()
        task = nil
    }

    private func handle(text: String?, isFinal: Bool, failed: Bool) {
        guard !done else { return }
        if let text { onText?(text) }
        if isFinal || failed {
            done = true
            onFinish?(failed && !isFinal)
        }
    }

    private func stopAudio() {
        if audio.isRunning { audio.stop() }
        if tapInstalled {
            audio.inputNode.removeTap(onBus: 0)
            tapInstalled = false
        }
    }

    // 音声のスレッド・認識器のキューから呼ばれるので、メインアクターに縛らない
    nonisolated private static func tap(_ request: SFSpeechAudioBufferRecognitionRequest) -> AVAudioNodeTapBlock {
        { buffer, _ in request.append(buffer) }
    }

    nonisolated private static func handler(
        _ deliver: @escaping @Sendable (String?, Bool, Bool) -> Void
    ) -> (SFSpeechRecognitionResult?, Error?) -> Void {
        { result, error in
            deliver(result?.bestTranscription.formattedString, result?.isFinal ?? false, error != nil)
        }
    }
}

// MARK: iOS 26以降（端末内のSpeechAnalyzer）

@available(iOS 26.0, *)
final class ModernSpeechEngine: SpeechEngine {
    var onText: ((String) -> Void)?
    var onFinish: ((Bool) -> Void)?

    private let transcriber: SpeechTranscriber
    private let analyzer: SpeechAnalyzer
    private let format: AVAudioFormat
    private let audio = AVAudioEngine()
    private var continuation: AsyncStream<AnalyzerInput>.Continuation?
    private var resultsTask: Task<Void, Never>?
    private var tapInstalled = false
    private var done = false
    private var finalized = ""
    private var volatile = ""

    /// 日本語のモデルが取り込み済みのときだけ作る。未取り込みなら裏で取り込みを始め、今回は従来の認識器に任せる
    static func make(locale: Locale) async -> ModernSpeechEngine? {
        guard let supported = await SpeechTranscriber.supportedLocale(equivalentTo: locale) else { return nil }
        let transcriber = SpeechTranscriber(
            locale: supported,
            transcriptionOptions: [],
            reportingOptions: [.volatileResults],
            attributeOptions: []
        )
        switch await AssetInventory.status(forModules: [transcriber]) {
        case .installed:
            break
        case .supported, .downloading:
            Task.detached {
                if let request = try? await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
                    try? await request.downloadAndInstall()
                }
            }
            return nil
        default:
            return nil
        }
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else { return nil }
        return ModernSpeechEngine(transcriber: transcriber, format: format)
    }

    private init(transcriber: SpeechTranscriber, format: AVAudioFormat) {
        self.transcriber = transcriber
        self.format = format
        analyzer = SpeechAnalyzer(modules: [transcriber])
    }

    func start() async throws {
        let input = audio.inputNode
        let inputFormat = input.outputFormat(forBus: 0)
        guard inputFormat.sampleRate > 0, let converter = AVAudioConverter(from: inputFormat, to: format) else {
            throw SpeechEngineError.unavailable
        }
        let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream()
        self.continuation = continuation

        let transcriber = transcriber
        resultsTask = Task { [weak self] in
            do {
                for try await result in transcriber.results {
                    self?.handle(text: String(result.text.characters), isFinal: result.isFinal)
                }
                self?.end(failed: false)
            } catch {
                self?.end(failed: true)
            }
        }

        try await analyzer.start(inputSequence: stream)
        input.installTap(
            onBus: 0,
            bufferSize: 4096,
            format: inputFormat,
            block: Self.tap(converter: converter, format: format, continuation: continuation)
        )
        tapInstalled = true
        audio.prepare()
        try audio.start()
    }

    func finishInput() {
        stopAudio()
        continuation?.finish()
        let analyzer = analyzer
        Task { try? await analyzer.finalizeAndFinishThroughEndOfInput() }
    }

    func cancel() {
        done = true
        stopAudio()
        continuation?.finish()
        resultsTask?.cancel()
        let analyzer = analyzer
        Task { await analyzer.cancelAndFinishNow() }
    }

    private func handle(text: String, isFinal: Bool) {
        guard !done else { return }
        if isFinal {
            finalized += text
            volatile = ""
        } else {
            volatile = text
        }
        onText?(finalized + volatile)
    }

    private func end(failed: Bool) {
        guard !done else { return }
        done = true
        onFinish?(failed)
    }

    private func stopAudio() {
        if audio.isRunning { audio.stop() }
        if tapInstalled {
            audio.inputNode.removeTap(onBus: 0)
            tapInstalled = false
        }
    }

    /// マイクの形式を、モデルが読む形式へ変換して流す（音声のスレッドで動く）
    nonisolated private static func tap(
        converter: AVAudioConverter,
        format: AVAudioFormat,
        continuation: AsyncStream<AnalyzerInput>.Continuation
    ) -> AVAudioNodeTapBlock {
        { buffer, _ in
            let ratio = format.sampleRate / buffer.format.sampleRate
            let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up)) + 1
            guard let converted = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return }
            let once = OnceFlag()
            var error: NSError?
            converter.convert(to: converted, error: &error) { _, status in
                if once.used {
                    status.pointee = .noDataNow
                    return nil
                }
                once.used = true
                status.pointee = .haveData
                return buffer
            }
            guard error == nil, converted.frameLength > 0 else { return }
            continuation.yield(AnalyzerInput(buffer: converted))
        }
    }
}
