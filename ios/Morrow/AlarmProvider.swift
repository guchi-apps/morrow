import Foundation
import SwiftUI
import WebKit
import UserNotifications
#if canImport(AlarmKit)
import AlarmKit
#endif

/// チャットのアラームカード（#1646）とタイマーカード（#1674）。AlarmKit（iOS 26以降）でMorrowの1回限りのアラームを予約する口。
/// iPhoneの睡眠モード（睡眠スケジュール）の起床時刻を他のアプリから変える公開APIは無いので、Morrowのアラームが別に鳴る。
/// タイマーはAlarmKitのカウントダウンとして予約し、残り時間はウィジェット拡張のライブアクティビティ（#1692。
/// `MorrowWidget/TimerLiveActivity.swift`）が出す。**描く側が無いとシステムがアラームを消して鳴らさないことがある。**
/// 一時停止は置かない（AlarmKitは終了時刻を返さないので、予約時に控えた時刻でチャットの残り時間を出している）。
/// 予約した時刻はMorrowのサーバーへ送らない・保存しない。タイマーの印（秒数・終了時刻）だけ `UserDefaults` に残す。
///
/// Webからは `window.webkit.messageHandlers.morrowAlarm.postMessage({ action, ... })` で呼ぶ
/// （`src/lib/alarm/native.ts`・`src/lib/alarm/core.ts`・`src/lib/timer/core.ts`。名前・形を変えるときは両方を揃える）。
/// - `query`: `{ available, authorization, alarms: [{ id, at }], timers: [{ id, seconds, endsAt }], timerActivity: true }`（許可は求めない。`at`・`endsAt` はエポックミリ秒）
/// - `schedule`（`at`・`label`）: `{ status: "scheduled", id }` か `{ status: "denied" | "unavailable" | "failed" | "rejected" }`。初回は許可を求める
/// - `timer`（`seconds`・`label`）: 押した時点から `seconds` 秒後に鳴るタイマー（#1674）。返す形は `schedule` と同じ
/// - `cancel`（`id`）: `{ status: "ok" | "failed" | "rejected" }`
final class AlarmBridge: NSObject, WKScriptMessageHandlerWithReply {
    static let handlerName = "morrowAlarm"

    /// 予約できる先の上限（Web側の `ALARM_MAX_AHEAD_MS` と同じ7日）。
    private static let maxAhead: TimeInterval = 7 * 24 * 60 * 60

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) async -> (Any?, String?) {
        // Morrow自身のオリジンのメインフレームだけに答える（埋め込みの外部ページにアラームを作らせない）
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame,
              origin.protocol == AppConfig.baseURL.scheme,
              origin.host == AppConfig.baseURL.host,
              let body = message.body as? [String: Any]
        else { return (["status": "rejected", "available": false] as [String: Any], nil) }

        if let action = body["action"] as? String, action.hasPrefix("watch") {
            return (await WatchNotifications.handle(body, maxAhead: Self.maxAhead), nil)
        }

        #if canImport(AlarmKit)
        if #available(iOS 26.0, *) {
            return (await MorrowAlarms.handle(body, maxAhead: Self.maxAhead), nil)
        }
        #endif
        if body["action"] as? String == "query" { return (["available": false], nil) }
        return (["status": "unavailable"], nil)
    }
}

#if canImport(AlarmKit)
@available(iOS 26.0, *)
enum MorrowAlarms {
    /// タイマーの長さの上限（Web側の `TIMER_MAX_SECONDS` と同じ24時間）。
    private static let maxTimerSeconds: TimeInterval = 24 * 60 * 60
    /// タイマーとして予約したものの印（id → 秒数と終了時刻）。AlarmKitは区別も終了時刻も返さないため、
    /// この端末の `UserDefaults` にだけ持つ（サーバー・DBへは送らない）。鳴り終えた・止めたidは `query` で消す。
    /// #1692より前の印は秒数だけ（固定時刻のアラームなので、終了時刻は予約の時刻から分かる）。
    private static let timerStoreKey = "morrowAlarmTimers"

    /// アラームのラベル（id → ラベル）。AlarmKitは返さないので、WatchのウィジェットへはこれをWatchSyncが添える（#1794）。
    private static let labelStoreKey = "morrowAlarmLabels"

    /// Watchへ渡すiPhoneのアラーム1件。
    nonisolated struct PhoneAlarm: Sendable {
        let id: String
        let at: Date
        let label: String
    }

    /// これから鳴るアラーム（タイマーは除く）。一覧を読めなかった回はnil。
    static func watchList() -> [PhoneAlarm]? {
        guard let list = try? AlarmManager.shared.alarms else { return nil }
        let labels = UserDefaults.standard.dictionary(forKey: labelStoreKey) as? [String: String] ?? [:]
        let timers = storedTimers()
        let result: [PhoneAlarm] = list.compactMap { alarm in
            let id = alarm.id.uuidString
            guard alarm.state == .scheduled, timers[id] == nil,
                  case .fixed(let date)? = alarm.schedule, date > Date() else { return nil }
            return PhoneAlarm(id: id, at: date, label: labels[id] ?? "アラーム")
        }
        // 無くなったアラームのラベルは消す
        let ids = Set(list.map { $0.id.uuidString })
        UserDefaults.standard.set(labels.filter { ids.contains($0.key) }, forKey: labelStoreKey)
        return result
    }

    static func handle(_ body: [String: Any], maxAhead: TimeInterval) async -> [String: Any] {
        switch body["action"] as? String {
        case "query":
            return query()
        case "schedule":
            guard let at = (body["at"] as? NSNumber)?.doubleValue else { return ["status": "rejected"] }
            let date = Date(timeIntervalSince1970: at / 1000)
            let interval = date.timeIntervalSinceNow
            guard interval > 0, interval <= maxAhead else { return ["status": "rejected"] }
            let raw = (body["label"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let label = raw.isEmpty ? "起床" : String(raw.prefix(40))
            return await scheduleAlarm(label: label, date: date)
        case "timer":
            guard let seconds = (body["seconds"] as? NSNumber)?.doubleValue,
                  seconds >= 1, seconds <= Self.maxTimerSeconds else { return ["status": "rejected"] }
            let raw = (body["label"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let label = raw.isEmpty ? "タイマー" : String(raw.prefix(40))
            return await startTimer(seconds: seconds, label: label)
        case "cancel":
            guard let text = body["id"] as? String, let id = UUID(uuidString: text) else { return ["status": "rejected"] }
            do {
                try AlarmManager.shared.cancel(id: id)
                var timers = storedTimers()
                if timers.removeValue(forKey: text) != nil { setStoredTimers(timers) }
                await WatchSync.shared.push()
                return ["status": "ok"]
            } catch {
                return ["status": "failed"]
            }
        default:
            return ["status": "rejected"]
        }
    }

    private static func authorizationName(_ state: AlarmManager.AuthorizationState) -> String {
        switch state {
        case .authorized: return "authorized"
        case .denied: return "denied"
        default: return "notDetermined"
        }
    }

    private static func query() -> [String: Any] {
        let manager = AlarmManager.shared
        var alarms: [[String: Any]] = []
        var timers: [[String: Any]] = []
        let marked = storedTimers()
        var activeIds = Set<String>()
        let list = try? manager.alarms
        for alarm in list ?? [] {
            // 鳴り終えた・止めたものは出さない（鳴っている最中も一覧から外す）
            guard alarm.state == .scheduled || alarm.state == .countdown || alarm.state == .paused else { continue }
            let id = alarm.id.uuidString
            var fixedDate: Date?
            if case .fixed(let date)? = alarm.schedule { fixedDate = date }
            if let mark = marked[id] {
                activeIds.insert(id)
                var timer: [String: Any] = ["id": id, "seconds": mark.seconds]
                if let endsAt = mark.endsAt ?? fixedDate { timer["endsAt"] = endsAt.timeIntervalSince1970 * 1000 }
                timers.append(timer)
            } else if let date = fixedDate {
                activeIds.insert(id)
                alarms.append(["id": id, "at": date.timeIntervalSince1970 * 1000])
            }
        }
        // 鳴り終えた・止めたタイマーの印を消す。一覧を読めなかった回は消さない（実行中のタイマーを見失う）
        if list != nil {
            let remaining = marked.filter { activeIds.contains($0.key) }
            if remaining.count != marked.count { setStoredTimers(remaining) }
        }
        return [
            "available": true,
            "authorization": authorizationName(manager.authorizationState),
            "alarms": alarms,
            "timers": timers,
            // タイマーの残り時間をライブアクティビティに出せる（#1692）。出せないアプリはこれを返さない
            "timerActivity": true,
        ]
    }

    private struct TimerMark {
        let seconds: Double
        /// 鳴る時刻（エポック秒で保存する）。#1692より前の印には無い。
        let endsAt: Date?
    }

    private static func storedTimers() -> [String: TimerMark] {
        let raw = UserDefaults.standard.dictionary(forKey: timerStoreKey) ?? [:]
        return raw.compactMapValues { value in
            if let seconds = value as? NSNumber { return TimerMark(seconds: seconds.doubleValue, endsAt: nil) }
            guard let entry = value as? [String: Any], let seconds = entry["seconds"] as? NSNumber else { return nil }
            let endsAt = (entry["endsAt"] as? NSNumber).map { Date(timeIntervalSince1970: $0.doubleValue) }
            return TimerMark(seconds: seconds.doubleValue, endsAt: endsAt)
        }
    }

    private static func setStoredTimers(_ timers: [String: TimerMark]) {
        let raw: [String: Any] = timers.mapValues { mark in
            var entry: [String: Any] = ["seconds": mark.seconds]
            if let endsAt = mark.endsAt { entry["endsAt"] = endsAt.timeIntervalSince1970 }
            return entry
        }
        UserDefaults.standard.set(raw, forKey: timerStoreKey)
    }

    /// まだ決まっていなければ許可を求める。
    private static func authorize() async -> Bool {
        let manager = AlarmManager.shared
        var state = manager.authorizationState
        if state == .notDetermined {
            state = (try? await manager.requestAuthorization()) ?? .denied
        }
        return state == .authorized
    }

    private static func alert(label: String) -> AlarmPresentation.Alert {
        let stop = AlarmButton(text: "止める", textColor: .white, systemImageName: "stop.circle")
        return AlarmPresentation.Alert(title: LocalizedStringResource(stringLiteral: label), stopButton: stop)
    }

    private static func scheduleAlarm(label: String, date: Date) async -> [String: Any] {
        guard await authorize() else { return ["status": "denied"] }
        let attributes = AlarmAttributes<MorrowAlarmMetadata>(
            presentation: AlarmPresentation(alert: alert(label: label)),
            tintColor: MorrowAlarmMetadata.tint
        )
        let configuration = AlarmManager.AlarmConfiguration<MorrowAlarmMetadata>.alarm(
            schedule: .fixed(date),
            attributes: attributes
        )
        let id = UUID()
        do {
            _ = try await AlarmManager.shared.schedule(id: id, configuration: configuration)
            var labels = UserDefaults.standard.dictionary(forKey: labelStoreKey) as? [String: String] ?? [:]
            labels[id.uuidString] = label
            UserDefaults.standard.set(labels, forKey: labelStoreKey)
            await WatchSync.shared.push()
            return ["status": "scheduled", "id": id.uuidString]
        } catch {
            return ["status": "failed"]
        }
    }

    /// 押した時点（初回は許可した時点。#1681）から `seconds` 秒後に鳴るタイマー（#1674）。AlarmKitのカウントダウンにして、
    /// 残り時間をライブアクティビティに出す（#1692）。
    private static func startTimer(seconds: TimeInterval, label: String) async -> [String: Any] {
        guard await authorize() else { return ["status": "denied"] }
        let attributes = AlarmAttributes<MorrowAlarmMetadata>(
            presentation: AlarmPresentation(
                alert: alert(label: label),
                countdown: AlarmPresentation.Countdown(title: LocalizedStringResource(stringLiteral: label))
            ),
            tintColor: MorrowAlarmMetadata.tint
        )
        let configuration = AlarmManager.AlarmConfiguration<MorrowAlarmMetadata>.timer(
            duration: seconds,
            attributes: attributes
        )
        let id = UUID()
        do {
            let endsAt = Date(timeIntervalSinceNow: seconds)
            _ = try await AlarmManager.shared.schedule(id: id, configuration: configuration)
            var timers = storedTimers()
            timers[id.uuidString] = TimerMark(seconds: seconds, endsAt: endsAt)
            setStoredTimers(timers)
            return ["status": "scheduled", "id": id.uuidString]
        } catch {
            return ["status": "failed"]
        }
    }
}
#endif


/// Watchへの転送はiOSの通知設定と端末の状態に依存する。予約は端末内にだけ保持する。
/// #1756から、同じ予約をApple WatchのMorrow（`ios/MorrowWatch/`）へも渡し、止めるまで続く振動で鳴らす。
/// この通知は、Watchアプリが無い・予約できなかったときの予備として残す。
/// `watchQuery` は `watch: { paired, installed, armedId? }` を足して返す（`armedId` はWatchが振動で予約済みの1件）。
private enum WatchNotifications {
    private static let prefix = WatchSync.prefix

    /// `maxAhead` は予備の通知の上限（7日）。Watchの振動は36時間先からしか予約できず、Watchアプリ側で判定する。
    static func handle(_ body: [String: Any], maxAhead: TimeInterval) async -> [String: Any] {
        let center = UNUserNotificationCenter.current()
        switch body["action"] as? String {
        case "watchQuery":
            let settings = await center.notificationSettings()
            let authorization: String
            switch settings.authorizationStatus {
            case .authorized, .provisional, .ephemeral: authorization = "authorized"
            case .denied: authorization = "denied"
            default: authorization = "notDetermined"
            }
            let requests = await center.pendingNotificationRequests()
            let alarms: [[String: Any]] = requests.compactMap { request in
                guard request.identifier.hasPrefix(prefix),
                      let trigger = request.trigger as? UNCalendarNotificationTrigger,
                      let date = trigger.nextTriggerDate() else { return nil }
                return ["id": request.identifier, "at": date.timeIntervalSince1970 * 1000]
            }
            return ["available": true, "authorization": authorization, "alarms": alarms, "watch": WatchSync.shared.status()]
        case "watchSchedule":
            guard let at = (body["at"] as? NSNumber)?.doubleValue, at.isFinite else { return ["status": "rejected"] }
            let date = Date(timeIntervalSince1970: at / 1000)
            guard date.timeIntervalSinceNow > 0, date.timeIntervalSinceNow <= maxAhead else { return ["status": "rejected"] }
            do {
                guard try await center.requestAuthorization(options: [.alert, .sound, .badge]) else { return ["status": "denied"] }
                let raw = (body["label"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                let content = UNMutableNotificationContent()
                content.title = raw.isEmpty ? "お知らせ" : String(raw.prefix(40))
                content.body = "指定した時刻です。"
                content.sound = .default
                var calendar = Calendar(identifier: .gregorian)
                calendar.timeZone = TimeZone(secondsFromGMT: 0)!
                var components = calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
                // calendarを省くと端末の暦（和暦など）で年が解釈され、鳴らない時刻になる
                components.calendar = calendar
                components.timeZone = calendar.timeZone
                let trigger = UNCalendarNotificationTrigger(dateMatching: components, repeats: false)
                let id = prefix + UUID().uuidString
                try await center.add(UNNotificationRequest(identifier: id, content: content, trigger: trigger))
                await WatchSync.shared.push()
                return ["status": "scheduled", "id": id]
            } catch {
                return ["status": "failed"]
            }
        case "watchCancel":
            guard let id = body["id"] as? String, id.hasPrefix(prefix), UUID(uuidString: String(id.dropFirst(prefix.count))) != nil else {
                return ["status": "rejected"]
            }
            center.removePendingNotificationRequests(withIdentifiers: [id])
            await WatchSync.shared.push()
            return ["status": "ok"]
        default:
            return ["status": "rejected"]
        }
    }
}
