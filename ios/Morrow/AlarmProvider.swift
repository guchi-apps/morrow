import Foundation
import SwiftUI
import WebKit
#if canImport(AlarmKit)
import AlarmKit
#endif

/// チャットのアラームカード（#1646）。AlarmKit（iOS 26以降）でMorrowの1回限りのアラームを予約する口。
/// iPhoneの睡眠モード（睡眠スケジュール）の起床時刻を他のアプリから変える公開APIは無いので、Morrowのアラームが別に鳴る。
/// 予約した時刻はMorrowのサーバーへ送らない・保存しない（AlarmKitが端末に持つだけ）。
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
            return await schedule(at: date, label: label)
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
        if let list = try? manager.alarms {
            for alarm in list {
                // 鳴り終えた・止めたものは出さない（カウントダウン中と一時停止も残っている扱い。#1674）
                guard alarm.state == .scheduled || alarm.state == .countdown || alarm.state == .paused else { continue }
                if case .fixed(let date)? = alarm.schedule {
                    alarms.append(["id": alarm.id.uuidString, "at": date.timeIntervalSince1970 * 1000])
                } else if let seconds = alarm.countdownDuration?.preAlert, seconds > 0 {
                    // タイマー（#1674）。`seconds` はAlarmKitの設定値で、残り秒そのものではない
                    timers.append(["id": alarm.id.uuidString, "seconds": seconds])
                }
            }
        }
        return [
            "available": true,
            "authorization": authorizationName(manager.authorizationState),
            "alarms": alarms,
            "timers": timers,
        ]
    }

    private static func schedule(at date: Date, label: String) async -> [String: Any] {
        let manager = AlarmManager.shared
        var state = manager.authorizationState
        if state == .notDetermined {
            state = (try? await manager.requestAuthorization()) ?? .denied
        }
        guard state == .authorized else { return ["status": "denied"] }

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
            return ["status": "scheduled", "id": id.uuidString]
        } catch {
            return ["status": "failed"]
        }
    }

    /// 押した時点から `seconds` 秒後に鳴るタイマー（#1674）。AlarmKitの `timer` を使う（秒単位で数える）。
    private static func startTimer(seconds: TimeInterval, label: String) async -> [String: Any] {
        let manager = AlarmManager.shared
        var state = manager.authorizationState
        if state == .notDetermined {
            state = (try? await manager.requestAuthorization()) ?? .denied
        }
        guard state == .authorized else { return ["status": "denied"] }

        let stop = AlarmButton(text: "止める", textColor: .white, systemImageName: "stop.circle")
        let alert = AlarmPresentation.Alert(title: LocalizedStringResource(stringLiteral: label), stopButton: stop)
        let attributes = AlarmAttributes<MorrowAlarmMetadata>(
            presentation: AlarmPresentation(alert: alert),
            tintColor: Color("AccentColor")
        )
        let configuration = AlarmManager.AlarmConfiguration<MorrowAlarmMetadata>.timer(
            duration: seconds,
            attributes: attributes,
            stopIntent: nil,
            secondaryIntent: nil,
            sound: .default
        )
        let id = UUID()
        do {
            _ = try await manager.schedule(id: id, configuration: configuration)
            return ["status": "scheduled", "id": id.uuidString]
        } catch {
            return ["status": "failed"]
        }
    }
}
#endif
