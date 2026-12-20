import Foundation
import SwiftUI
import UserNotifications
import WatchConnectivity
import WatchKit
import WidgetKit

/// Watchに届いた予約（iPhoneのカードから）と、この時計で試しに作った予約。
struct WatchAlarm: Identifiable, Equatable {
    let id: String
    let at: Date
    let label: String
    /// 「1分後に試す」で作ったもの（iPhoneの一覧には無い）。
    let local: Bool
}

/// Watchでタップされた通知（iPhoneから転送されたメール通知など。#1795）。画面に出すだけで保存しない。
struct WatchNotice: Identifiable, Equatable {
    let id: String
    let title: String
    let body: String
    let at: Date
}

/// 予約の一覧・スマートアラームの予約・鳴らす処理（#1756）。
///
/// iPhoneとの受け渡し（`ios/Morrow/WatchSync.swift` と同じ鍵。`ios/scripts/check-consistency.mjs` が照合する）:
/// - iPhone → Watch: application context の `alarms`（`[{ id, at（エポック秒）, label }]`）。iPhoneで予約中のWatch向けの通知の全件で、届くたびに置き換える
/// - iPhone → Watch: 同じ context の `phoneAlarms`（同じ形）。iPhoneのアラーム（#1794）。表示するだけで、**Watchでは予約しない**（`alarms` に混ぜない）
/// - Watch → iPhone: application context の `armedId`・`armedAt`（この時計がスマートアラームとして予約した1件。無ければ空文字と0）
/// - Watch → iPhone: user info の `cancel`（この時計で取り消した予約のid。iPhoneの通知も取り消す）
///
/// 予約（`start(at:)`）は前面のときしかできないので、裏で予約を受け取ったら、この時計に「タップで振動を予約」の
/// 通知を出す（#1787）。押すとアプリが前面で開き、`becameActive()` → `arm()` が予約する。36時間より先の分は、
/// 通知を「時刻の36時間前」に予約しておく（その時点で起こされなくても出る。前面で受け取った回も予約する。#1791）。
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
    private static let phoneKey = "morrowWatchPhoneAlarms"
    /// 予約を促す通知（#1787）。出すのは未予約の近い1件だけなので、idは1つに固定する。
    nonisolated static let reminderId = "morrow-watch-arm-reminder"
    static let reminderCategory = "morrow-watch-arm"
    /// 促す通知を出した（予約した）予約（id＋時刻）。同じ予約で何度も鳴らさない。
    private static let remindedKey = "morrowWatchReminded"

    @Published private(set) var alarms: [WatchAlarm] = []
    /// iPhoneのアラーム（これから鳴る分）。振動の予約の対象ではない。
    @Published private(set) var phoneAlarms: [WatchAlarm] = []
    /// スマートアラームとして予約済みの1件のid。
    @Published private(set) var armedId: String?
    /// 振動を鳴らしている最中（アプリを開いて止めるボタンを出す）。
    @Published private(set) var ringing: WatchAlarm?
    /// 予約に失敗した・前の予約を取り消せなかったなどの知らせ。
    @Published private(set) var notice: String?
    /// タップされた通知の内容（#1795）。閉じるとnil。
    @Published var opened: WatchNotice?

    private var session: WKExtendedRuntimeSession?
    private var sessionAlarmId: String?
    private var started = false
    /// 時刻に起こされて、鳴らすかを決めている最中。
    private var deciding = false
    /// 促す通知の更新（順に当てる）。
    private var reminderTask: Task<Void, Never>?
    /// iPhoneからの受け渡しで起こされた背景タスク。受け取りと通知の更新が済んだら完了させる。
    private var connectivityTasks: [WKWatchConnectivityRefreshBackgroundTask] = []

    func start() {
        guard !started else { return }
        started = true
        load()
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        let action = UNNotificationAction(identifier: "arm", title: "振動で予約", options: [.foreground])
        center.setNotificationCategories([UNNotificationCategory(identifier: Self.reminderCategory, actions: [action], intentIdentifiers: [])])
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
        // 促す通知を出せるように、まだ聞いていなければ許可を聞く（前面のときだけ聞ける）
        Task {
            let center = UNUserNotificationCenter.current()
            if await center.notificationSettings().authorizationStatus == .notDetermined,
               (try? await center.requestAuthorization(options: [.alert, .sound])) == true {
                // 許可の前は通知を予約していないので、許可されたらここで予約する（#1791）
                refreshReminder()
            }
        }
    }

    /// iPhoneからの受け渡しで起こされた（#1787）。受け取りと促す通知の更新が済むまで持つ。
    func hold(_ task: WKWatchConnectivityRefreshBackgroundTask) {
        start()
        connectivityTasks.append(task)
        finishConnectivityTasks()
        // 受け取りが来ないまま持ち続けると、システムに止められる。20秒で手放す
        Task {
            try? await Task.sleep(for: .seconds(20))
            self.completeConnectivityTasks()
        }
    }

    private func finishConnectivityTasks() {
        guard !connectivityTasks.isEmpty else { return }
        Task {
            await reminderTask?.value
            guard WCSession.default.activationState == .activated, !WCSession.default.hasContentPending else { return }
            completeConnectivityTasks()
        }
    }

    private func completeConnectivityTasks() {
        let tasks = connectivityTasks
        connectivityTasks = []
        for task in tasks { task.setTaskCompletedWithSnapshot(false) }
    }

    // MARK: - 一覧

    private func load() {
        let now = Date()
        let remote = Self.read(Self.remoteKey, local: false)
        let local = Self.read(Self.localKey, local: true)
        alarms = (remote + local).filter { $0.at.addingTimeInterval(Self.ringWindow) > now }.sorted { $0.at < $1.at }
        armedId = UserDefaults.standard.dictionary(forKey: Self.armedKey)?["id"] as? String
        phoneAlarms = Self.read(Self.phoneKey, local: false).filter { $0.at > now }.sorted { $0.at < $1.at }
        publish()
    }

    /// スマートスタックのウィジェット（#1794）へ一覧を渡す。変わった回だけ更新を頼む。
    private func publish() {
        let watch = alarms.map { WatchAlarmItem(id: $0.id, at: $0.at, label: $0.label, kind: .watch, armed: $0.id == armedId) }
        let phone = phoneAlarms.map { WatchAlarmItem(id: $0.id, at: $0.at, label: $0.label, kind: .phone, armed: false) }
        if AlarmSnapshot.write((watch + phone).sorted { $0.at < $1.at }) {
            WidgetCenter.shared.reloadTimelines(ofKind: AlarmSnapshot.widgetKind)
        }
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
        publish()
    }

    /// iPhoneから届いた一覧で置き換える（この時計で作った試しの予約は残す）。
    fileprivate func receive(context: [String: Any]) {
        // 文字盤の天気用のトークン（#1796）。空はログアウト、鍵が無ければ変えない
        if let token = context["widgetToken"] as? String {
            WatchWidgetToken.apply(token: token, owner: context["widgetOwner"] as? String ?? "")
        }
        if let phone = context["phoneAlarms"] as? [[String: Any]] {
            Self.write(Self.phoneKey, phone.compactMap { Self.parse($0, local: false) })
        }
        guard let list = context["alarms"] as? [[String: Any]] else { return }
        let remote = list.compactMap { Self.parse($0, local: false) }
        Self.write(Self.remoteKey, remote)
        load()
        // 前面なら予約し、裏なら促す通知を出す（どちらも arm() の中で決まる）
        arm()
        finishConnectivityTasks()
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
    /// 裏にいる・予約できないときは、促す通知（#1787）の更新だけ行う。
    private func arm() {
        defer { refreshReminder() }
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
        publish()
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

    // MARK: - 予約を促す通知（#1787）

    private func refreshReminder() {
        let previous = reminderTask
        reminderTask = Task {
            await previous?.value
            await self.applyReminder()
        }
    }

    /// 未予約の近い1件（iPhoneから届いたもの）について、タップで開いて予約してもらう通知を出す。
    /// 36時間より先なら、その36時間前に出るよう予約する（前面でも）。36時間以内は前面でなければすぐ出す。
    /// 予約できた・無くなった・別の予約に変わったら、前の通知は外す。
    private func applyReminder() async {
        let center = UNUserNotificationCenter.current()
        let now = Date()
        let target = ringing == nil ? alarms.first(where: { !$0.local && $0.at > now }) : nil
        let key = target.map { "\($0.id)@\(Int($0.at.timeIntervalSince1970))" }
        let reminded = UserDefaults.standard.string(forKey: Self.remindedKey)
        guard let target, let key, target.id != armedId else {
            clearReminder(center)
            return
        }
        if reminded == key { return }
        clearReminder(center)
        let delay = target.at.addingTimeInterval(-Self.maxAhead).timeIntervalSince(now)
        // 36時間以内で前面なら arm() がすでに予約を試している（出しても前面では表示されない）
        if delay <= 1, WKApplication.shared().applicationState == .active { return }
        // 許可の前でも add は成功することがある。出せない回に「出した」と記録しない
        let status = await center.notificationSettings().authorizationStatus
        guard status == .authorized || status == .provisional else { return }
        let content = UNMutableNotificationContent()
        content.title = "振動の予約"
        content.body = "\(Self.timeText(target.at)) \(target.label)。タップすると、止めるまで続く振動で予約します。"
        content.sound = .default
        content.categoryIdentifier = Self.reminderCategory
        let trigger = delay > 1 ? UNTimeIntervalNotificationTrigger(timeInterval: delay, repeats: false) : nil
        do {
            try await center.add(UNNotificationRequest(identifier: Self.reminderId, content: content, trigger: trigger))
            UserDefaults.standard.set(key, forKey: Self.remindedKey)
        } catch {
            // 通知を予約できないときは、従来どおり自分で開けば予約される
        }
    }

    private func clearReminder(_ center: UNUserNotificationCenter) {
        guard UserDefaults.standard.string(forKey: Self.remindedKey) != nil else { return }
        center.removePendingNotificationRequests(withIdentifiers: [Self.reminderId])
        center.removeDeliveredNotifications(withIdentifiers: [Self.reminderId])
        UserDefaults.standard.removeObject(forKey: Self.remindedKey)
    }

    static func timeText(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "ja_JP")
        formatter.dateFormat = Calendar.current.isDateInToday(date) ? "今日 H:mm" : "M/d(E) H:mm"
        return formatter.string(from: date)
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
        // 通知のシートが「止める」を隠さないように閉じる（#1795）
        opened = nil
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

extension WatchAlarmStore: UNUserNotificationCenterDelegate {
    /// 前面では促す通知を出さず、その場で予約する。36時間前の通知が前面で届く回は、ここでしか予約の機会が無い。
    /// それ以外（iPhoneから転送されたメール通知など）は、ここで返さないと表示されないのでバナーと音で出す（#1795）。
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        guard notification.request.identifier == Self.reminderId else { return [.banner, .sound] }
        Task { @MainActor in self.arm() }
        return []
    }

    /// 通知を押すとアプリが前面で開く。予約の促し（「振動で予約」を含む）は `becameActive()` が予約するので何もしない。
    /// それ以外は押した通知の内容を出す（#1795）。
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let request = response.notification.request
        guard request.identifier != Self.reminderId,
              response.actionIdentifier == UNNotificationDefaultActionIdentifier else { return }
        let id = request.identifier
        let title = request.content.title
        let body = request.content.body
        let at = response.notification.date
        await MainActor.run {
            if self.ringing == nil { self.opened = WatchNotice(id: id, title: title, body: body, at: at) }
        }
    }
}

extension WatchAlarmStore: WCSessionDelegate {
    nonisolated func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: (any Error)?) {
        let context = session.receivedApplicationContext
        Task { @MainActor in
            self.receive(context: context)
            self.report()
            self.finishConnectivityTasks()
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        Task { @MainActor in self.receive(context: applicationContext) }
    }
}
