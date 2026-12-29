import Foundation
import UserNotifications
import WatchConnectivity

/// iPhone → Apple WatchのMorrow（`ios/MorrowWatch/`）へ、Watch向けの通知の予約を渡す（#1756）。
///
/// Watchアプリは受け取った予約のうち近い1件を、スマートアラームの実行枠で「止めるまで続く振動」として予約する。
/// ただしその予約はWatchアプリが前面のときにしかできない（Appleの資料）ので、カードには「Watchで開く」案内を出す。
/// 従来のローカル通知（`AlarmProvider.swift` の `WatchNotifications`）は予備として残し、同じidで対応させる。
///
/// 受け渡しの鍵（`ios/MorrowWatch/WatchAlarmStore.swift` と同じ。`ios/scripts/check-consistency.mjs` が照合する）:
/// - iPhone → Watch: application context の `alarms`（`[{ id, at（エポック秒）, label }]`。予約中の全件）
/// - iPhone → Watch: 同じ context の `phoneAlarms`（同じ形。iPhoneのアラーム。#1794）。Watchでは表示するだけで予約しないので、`alarms` に混ぜない
/// - iPhone → Watch: 同じ context の `widgetToken`・`widgetOwner`（文字盤の天気用。#1796。空はログアウト）
/// - Watch → iPhone: application context の `armedId`・`armedAt`、user info の `cancel`
/// 予約した時刻はiPhoneとWatchの中だけに置き、Morrowのサーバーへは送らない。
nonisolated final class WatchSync: NSObject, WCSessionDelegate, @unchecked Sendable {
    static let shared = WatchSync()

    /// Watch向けの通知のidの頭（`WatchNotifications` と同じ）。
    static let prefix = "morrow-watch-alarm-"

    func activate() {
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    /// Watchの状態。カードの表示に使う。
    /// - `paired`: Apple Watchがペアリングされているか
    /// - `installed`: WatchにMorrowが入っているか
    /// - `armedId`: Watchが振動で予約済みの1件（無ければnil）
    func status() -> [String: Any] {
        guard WCSession.isSupported(), WCSession.default.activationState == .activated else {
            return ["paired": false, "installed": false]
        }
        let session = WCSession.default
        var result: [String: Any] = ["paired": session.isPaired, "installed": session.isWatchAppInstalled]
        if let armed = session.receivedApplicationContext["armedId"] as? String, !armed.isEmpty {
            result["armedId"] = armed
        }
        return result
    }

    /// 予約中のWatch向けの通知とiPhoneのアラームの全件をWatchへ送る（予約・取り消しのたびに呼ぶ）。
    func push() async {
        guard WCSession.isSupported(), WCSession.default.activationState == .activated,
              WCSession.default.isPaired, WCSession.default.isWatchAppInstalled else { return }
        let requests = await UNUserNotificationCenter.current().pendingNotificationRequests()
        let alarms: [[String: Any]] = requests.compactMap { request in
            guard request.identifier.hasPrefix(Self.prefix),
                  let trigger = request.trigger as? UNCalendarNotificationTrigger,
                  let date = trigger.nextTriggerDate() else { return nil }
            return ["id": request.identifier, "at": date.timeIntervalSince1970, "label": request.content.title]
        }
        // 文字盤の天気用のトークン（#1796）。application context は全体を置き換えるので、毎回一緒に送る
        var context: [String: Any] = await WidgetToken.watchPayload() as [String: Any]
        context["alarms"] = alarms
        #if canImport(AlarmKit)
        if #available(iOS 26.0, *) {
            // 一覧を読めなかった回は `phoneAlarms` を送らない（Watchは前の内容を残す）
            if let list = await MorrowAlarms.watchList() {
                context["phoneAlarms"] = list.map { ["id": $0.id, "at": $0.at.timeIntervalSince1970, "label": $0.label] as [String: Any] }
            }
        } else {
            context["phoneAlarms"] = [[String: Any]]()
        }
        #else
        context["phoneAlarms"] = [[String: Any]]()
        #endif
        try? WCSession.default.updateApplicationContext(context)
    }

    // MARK: - WCSessionDelegate

    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: (any Error)?) {
        guard activationState == .activated else { return }
        Task { await self.push() }
    }

    func sessionDidBecomeInactive(_ session: WCSession) {}

    func sessionDidDeactivate(_ session: WCSession) {
        // Watchを切り替えたときは、新しいWatchと繋ぎ直す
        WCSession.default.activate()
    }

    func sessionWatchStateDidChange(_ session: WCSession) {
        Task { await self.push() }
    }

    /// Watchで取り消した予約は、iPhoneの予備の通知も取り消す。
    func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
        guard let id = userInfo["cancel"] as? String, id.hasPrefix(Self.prefix) else { return }
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [id])
        Task { await self.push() }
    }
}
