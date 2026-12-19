import Foundation
import SwiftUI
import WatchConnectivity
import WatchKit

/// Watchに届いた予約（iPhoneのカードから）と、この時計で試しに作った予約。
struct WatchAlarm: Identifiable, Equatable {
    let id: String
    let at: Date
    let label: String
    /// 「1分後に試す」で作ったもの（iPhoneの一覧には無い）。
    let local: Bool
}

/// 予約の一覧・スマートアラームの予約・鳴らす処理（#1756）。
///
/// iPhoneとの受け渡し（`ios/Morrow/WatchSync.swift` と同じ鍵。`ios/scripts/check-consistency.mjs` が照合する）:
/// - iPhone → Watch: application context の `alarms`（`[{ id, at（エポック秒）, label }]`）。iPhoneで予約中のWatch向けの通知の全件で、届くたびに置き換える
/// - Watch → iPhone: application context の `armedId`・`armedAt`（この時計がスマートアラームとして予約した1件。無ければ空文字と0）
/// - Watch → iPhone: user info の `cancel`（この時計で取り消した予約のid。iPhoneの通知も取り消す）
@MainActor
final class WatchAlarmStore: NSObject, ObservableObject {
    static let shared = WatchAlarmStore()

    /// スマートアラームを予約できる先の上限（Appleの資料の36時間）。
    static let maxAhead: TimeInterval = 36 * 60 * 60
    /// 時刻を過ぎても、この間は鳴らす対象として扱う（スマートアラームの実行枠は最大30分）。
    private static let ringWindow: TimeInterval = 30 * 60

    private static let localKey = "morrowWatchLocalAlarms"
    private static let remoteKey = "morrowWatchRemoteAlarms"
    private static let armedKey = "morrowWatchArmed"

    @Published private(set) var alarms: [WatchAlarm] = []
    /// スマートアラームとして予約済みの1件のid。
    @Published private(set) var armedId: String?
    /// 振動を鳴らしている最中（アプリを開いて止めるボタンを出す）。
    @Published private(set) var ringing: WatchAlarm?
    /// 予約に失敗した・前の予約を取り消せなかったなどの知らせ。
    @Published private(set) var notice: String?

    private var session: WKExtendedRuntimeSession?
    private var sessionAlarmId: String?
    private var started = false
    /// 時刻に起こされて、鳴らすかを決めている最中。
    private var deciding = false

    func start() {
        guard !started else { return }
        started = true
        load()
        if WCSession.isSupported() {
            WCSession.default.delegate = self
            WCSession.default.activate()
        }
    }

    /// アプリが前面に来た。予約はこのときにしかできない。
    func becameActive() {
        start()
        load()
        arm()
    }

    // MARK: - 一覧

    private func load() {
        let now = Date()
        let remote = Self.read(Self.remoteKey, local: false)
        let local = Self.read(Self.localKey, local: true)
        alarms = (remote + local).filter { $0.at.addingTimeInterval(Self.ringWindow) > now }.sorted { $0.at < $1.at }
        armedId = UserDefaults.standard.dictionary(forKey: Self.armedKey)?["id"] as? String
    }

    private static func read(_ key: String, local: Bool) -> [WatchAlarm] {
        let raw = UserDefaults.standard.array(forKey: key) as? [[String: Any]] ?? []
        return raw.compactMap { parse($0, local: local) }
    }

    private static func parse(_ entry: [String: Any], local: Bool) -> WatchAlarm? {
        guard let id = entry["id"] as? String, !id.isEmpty,
              let at = (entry["at"] as? NSNumber)?.doubleValue, at.isFinite else { return nil }
        let label = (entry["label"] as? String).flatMap { $0.isEmpty ? nil : String($0.prefix(40)) } ?? "お知らせ"
        return WatchAlarm(id: id, at: Date(timeIntervalSince1970: at), label: label, local: local)
    }

    private static func write(_ key: String, _ list: [WatchAlarm]) {
        UserDefaults.standard.set(list.map { ["id": $0.id, "at": $0.at.timeIntervalSince1970, "label": $0.label] }, forKey: key)
    }

    private func save() {
        Self.write(Self.remoteKey, alarms.filter { !$0.local })
        Self.write(Self.localKey, alarms.filter { $0.local })
    }

    /// iPhoneから届いた一覧で置き換える（この時計で作った試しの予約は残す）。
    fileprivate func receive(context: [String: Any]) {
        guard let list = context["alarms"] as? [[String: Any]] else { return }
        let remote = list.compactMap { Self.parse($0, local: false) }
        Self.write(Self.remoteKey, remote)
        load()
        if WKApplication.shared().applicationState == .active { arm() }
    }

    /// 「1分後に試す」。実機で止めるまで振動するかを確かめるための予約。
    func addTest() {
        let alarm = WatchAlarm(id: "morrow-watch-test-\(UUID().uuidString)", at: Date().addingTimeInterval(60), label: "試し", local: true)
        alarms = (alarms + [alarm]).sorted { $0.at < $1.at }
        save()
        arm()
    }

    func cancel(_ alarm: WatchAlarm) {
        alarms.removeAll { $0.id == alarm.id }
        save()
        if !alarm.local, WCSession.default.activationState == .activated {
            WCSession.default.transferUserInfo(["cancel": alarm.id])
        }
        arm()
    }

    // MARK: - スマートアラームの予約

    /// 最も近い1件をスマートアラームとして予約する。前面にいるときだけ呼べる。
    private func arm() {
        guard ringing == nil, !deciding, WKApplication.shared().applicationState == .active else { return }
        // 鳴らしている実行枠は、次の予約のために取り消さない
        if let session, session.state == .running { return }
        let now = Date()
        let next = alarms.first { $0.at > now && $0.at.timeIntervalSince(now) <= Self.maxAhead }
        if let next, next.id == armedId {
            // 予約済み（アプリが一度終わっていても、予約はシステム側に残っている）
            return
        }
        if let session, session.state == .scheduled || session.state == .running {
            session.invalidate()
        }
        session = nil
        sessionAlarmId = nil
        guard let next else {
            setArmed(nil)
            return
        }
        notice = nil
        let created = WKExtendedRuntimeSession()
        created.delegate = self
        created.start(at: next.at)
        session = created
        sessionAlarmId = next.id
        setArmed(next)
    }

    private func setArmed(_ alarm: WatchAlarm?) {
        armedId = alarm?.id
        if let alarm {
            UserDefaults.standard.set(["id": alarm.id, "at": alarm.at.timeIntervalSince1970], forKey: Self.armedKey)
        } else {
            UserDefaults.standard.removeObject(forKey: Self.armedKey)
        }
        report()
    }

    /// iPhoneへ、この時計で予約済みの1件を知らせる（カードの表示に使う）。
    private func report() {
        guard WCSession.isSupported(), WCSession.default.activationState == .activated else { return }
        let armed = alarms.first { $0.id == armedId && !$0.local }
        try? WCSession.default.updateApplicationContext([
            "armedId": armed?.id ?? "",
            "armedAt": armed?.at.timeIntervalSince1970 ?? 0,
        ])
    }

    // MARK: - 鳴らす

    /// システムが時刻に起こして渡してきた実行枠。
    func adopt(_ extendedRuntimeSession: WKExtendedRuntimeSession) {
        start()
        load()
        extendedRuntimeSession.delegate = self
        session = extendedRuntimeSession
        if extendedRuntimeSession.state == .running { ring(extendedRuntimeSession) }
    }

    fileprivate func ring(_ running: WKExtendedRuntimeSession) {
        guard ringing == nil, !deciding else { return }
        deciding = true
        Task {
            // iPhoneで取り消した分を反映してから決める（起こされた直後は受け取り前のことがある）。待つのは最大3秒
            for _ in 0..<15 where WCSession.isSupported() && WCSession.default.activationState != .activated {
                try? await Task.sleep(for: .milliseconds(200))
            }
            if WCSession.isSupported(), WCSession.default.activationState == .activated {
                let context = WCSession.default.receivedApplicationContext
                if let list = context["alarms"] as? [[String: Any]] {
                    Self.write(Self.remoteKey, list.compactMap { Self.parse($0, local: false) })
                    load()
                }
            }
            deciding = false
            decide(running)
        }
    }

    private func decide(_ running: WKExtendedRuntimeSession) {
        guard ringing == nil, running.state == .running else { return }
        let now = Date()
        // 取り消し済みの予約（アプリが終わっていて実行枠を取り消せなかったもの）は鳴らさずに終える
        guard let alarm = alarms.first(where: { $0.at <= now.addingTimeInterval(60) && $0.at.addingTimeInterval(Self.ringWindow) > now }) else {
            running.invalidate()
            return
        }
        ringing = alarm
        // Stopを押す（またはアプリで止める）まで、2秒おきに振動を繰り返す
        running.notifyUser(hapticType: .notification) { _ in 2.0 }
    }

    /// アプリを開いた状態で止める。
    func stop() {
        session?.invalidate()
    }

    fileprivate func ended(_ ended: WKExtendedRuntimeSession, error: Error?) {
        // 置き換えのために自分で取り消した古い実行枠の知らせは無視する（新しい予約の印を消さない）
        guard ended === session || ringing != nil else { return }
        if let fired = ringing {
            alarms.removeAll { $0.id == fired.id }
            save()
        } else if let error {
            // アプリが一度終わると、前の予約の実行枠をこちらから取り消せない。その状態で別の時刻を予約すると断られうる
            notice = "振動を予約できませんでした。前の予約の時刻を過ぎてから、もう一度開いてください。（\(error.localizedDescription)）"
        }
        if session === ended {
            session = nil
            sessionAlarmId = nil
        }
        ringing = nil
        setArmed(nil)
        // 次の予約は前面にいるときだけできる（鳴った後に開いていれば、ここで予約される）
        arm()
    }
}

extension WatchAlarmStore: WKExtendedRuntimeSessionDelegate {
    nonisolated func extendedRuntimeSessionDidStart(_ extendedRuntimeSession: WKExtendedRuntimeSession) {
        Task { @MainActor in self.ring(extendedRuntimeSession) }
    }

    nonisolated func extendedRuntimeSessionWillExpire(_ extendedRuntimeSession: WKExtendedRuntimeSession) {}

    nonisolated func extendedRuntimeSession(
        _ extendedRuntimeSession: WKExtendedRuntimeSession,
        didInvalidateWith reason: WKExtendedRuntimeSessionInvalidationReason,
        error: (any Error)?
    ) {
        Task { @MainActor in self.ended(extendedRuntimeSession, error: error) }
    }
}

extension WatchAlarmStore: WCSessionDelegate {
    nonisolated func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: (any Error)?) {
        let context = session.receivedApplicationContext
        Task { @MainActor in
            self.receive(context: context)
            self.report()
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        Task { @MainActor in self.receive(context: applicationContext) }
    }
}
