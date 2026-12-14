import Foundation
import SwiftUI
import WebKit
import UserNotifications
#if canImport(AlarmKit)
import AlarmKit
#endif

/// チャットのアラームカード（#1646）とタイマーカード（#1674）。AlarmKit（iOS 26以降）でMorrowの1回限りのアラームを予約する口。
/// iPhoneの睡眠モード（睡眠スケジュール）の起床時刻を他のアプリから変える公開APIは無いので、Morrowのアラームが別に鳴る。
/// タイマーは押した時点＋指定秒数の**固定時刻のアラーム**として予約する（AlarmKitのカウントダウン表示はウィジェット拡張の
/// Live Activityが要り、無いとシステムがアラームを消して鳴らさないことがあるため使わない）。
/// 予約した時刻はMorrowのサーバーへ送らない・保存しない（AlarmKitが端末に持つだけ）。タイマーの印だけ `UserDefaults` に残す。
///
/// Webからは `window.webkit.messageHandlers.morrowAlarm.postMessage({ action, ... })` で呼ぶ
/// （`src/lib/alarm/native.ts`・`src/lib/alarm/core.ts`・`src/lib/timer/core.ts`。名前・形を変えるときは両方を揃える）。
/// - `query`: `{ available, authorization, alarms: [{ id, at }], timers: [{ id, seconds }] }`（許可は求めない。`at` はエポックミリ秒）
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
/// アラームに添える情報。今は持たない（AlarmKitの型の都合で必要）。
@available(iOS 26.0, *)
struct MorrowAlarmMetadata: AlarmMetadata {}

@available(iOS 26.0, *)
enum MorrowAlarms {
    /// タイマーの長さの上限（Web側の `TIMER_MAX_SECONDS` と同じ24時間）。
    private static let maxTimerSeconds: TimeInterval = 24 * 60 * 60
    /// タイマーとして予約した固定時刻のアラームの印（id → 秒数）。AlarmKitはタイマーとアラームを区別して返さないため、
    /// この端末の `UserDefaults` にだけ持つ（サーバー・DBへは送らない）。鳴り終えた・止めたidは `query` で消す。
    private static let timerStoreKey = "morrowAlarmTimers"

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
            return await schedule(label: label) { date }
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
        if let list = try? manager.alarms {
            for alarm in list {
                // 鳴り終えた・止めたものは出さない（鳴っている最中も一覧から外す）
                guard alarm.state == .scheduled || alarm.state == .countdown || alarm.state == .paused else { continue }
                guard case .fixed(let date)? = alarm.schedule else { continue }
                let id = alarm.id.uuidString
                activeIds.insert(id)
                if let seconds = marked[id] {
                    // タイマー（#1674）。押した時点から `seconds` 秒の固定時刻アラームとして予約している
                    timers.append(["id": id, "seconds": seconds])
                } else {
                    alarms.append(["id": id, "at": date.timeIntervalSince1970 * 1000])
                }
            }
        }
        // 鳴り終えた・止めたタイマーの印を消す（消し忘れると、次に同じidが来たときにアラームとして出す）
        let remaining = marked.filter { activeIds.contains($0.key) }
        if remaining.count != marked.count { setStoredTimers(remaining) }
        return [
            "available": true,
            "authorization": authorizationName(manager.authorizationState),
            "alarms": alarms,
            "timers": timers,
        ]
    }

    private static func storedTimers() -> [String: Double] {
        let raw = UserDefaults.standard.dictionary(forKey: timerStoreKey) ?? [:]
        return raw.compactMapValues { ($0 as? NSNumber)?.doubleValue }
    }

    private static func setStoredTimers(_ timers: [String: Double]) {
        UserDefaults.standard.set(timers, forKey: timerStoreKey)
    }

    /// `makeDate` は**許可を得た後に**呼ぶ（初回の許可ダイアログの間に短いタイマーの時刻が過ぎないように。#1681）。
    private static func schedule(
        label: String,
        timerSeconds: TimeInterval? = nil,
        makeDate: () -> Date
    ) async -> [String: Any] {
        let manager = AlarmManager.shared
        var state = manager.authorizationState
        if state == .notDetermined {
            state = (try? await manager.requestAuthorization()) ?? .denied
        }
        guard state == .authorized else { return ["status": "denied"] }
        let date = makeDate()

        let stop = AlarmButton(text: "止める", textColor: .white, systemImageName: "stop.circle")
        let alert = AlarmPresentation.Alert(title: LocalizedStringResource(stringLiteral: label), stopButton: stop)
        let attributes = AlarmAttributes<MorrowAlarmMetadata>(
            presentation: AlarmPresentation(alert: alert),
            tintColor: Color("AccentColor")
        )
        let configuration = AlarmManager.AlarmConfiguration<MorrowAlarmMetadata>.alarm(
            schedule: .fixed(date),
            attributes: attributes
        )
        let id = UUID()
        do {
            _ = try await manager.schedule(id: id, configuration: configuration)
            if let timerSeconds = timerSeconds {
                // 固定時刻のアラームとして予約するので、アラームとの区別をこの端末にだけ残す（#1674）
                var timers = storedTimers()
                timers[id.uuidString] = timerSeconds
                setStoredTimers(timers)
            }
            return ["status": "scheduled", "id": id.uuidString]
        } catch {
            return ["status": "failed"]
        }
    }

    /// 押した時点（初回は許可した時点）から `seconds` 秒後に鳴るタイマー（#1674）。**固定時刻のアラーム**として予約する
    /// （AlarmKitのカウントダウン表示はウィジェット拡張のLive Activityが要るため使わない。`AlarmConfiguration.timer` は使わない）。
    private static func startTimer(seconds: TimeInterval, label: String) async -> [String: Any] {
        return await schedule(label: label, timerSeconds: seconds) { Date(timeIntervalSinceNow: seconds) }
    }
}
#endif


/// Watchへの転送はiOSの通知設定と端末の状態に依存する。予約は端末内にだけ保持する。
private enum WatchNotifications {
    private static let prefix = "morrow-watch-alarm-"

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
            return ["available": true, "authorization": authorization, "alarms": alarms]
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
                return ["status": "scheduled", "id": id]
            } catch {
                return ["status": "failed"]
            }
        case "watchCancel":
            guard let id = body["id"] as? String, id.hasPrefix(prefix), UUID(uuidString: String(id.dropFirst(prefix.count))) != nil else {
                return ["status": "rejected"]
            }
            center.removePendingNotificationRequests(withIdentifiers: [id])
            return ["status": "ok"]
        default:
            return ["status": "rejected"]
        }
    }
}
