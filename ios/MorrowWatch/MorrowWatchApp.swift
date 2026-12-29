import SwiftUI
import WatchKit

/// Apple Watch用のMorrow（#1756）。チャットのカード（iPhone）で予約したWatch向けの通知を受け取り、
/// スマートアラームの実行枠（`WKExtendedRuntimeSession`）で、止めるまで続く振動として鳴らす。
///
/// Appleの資料（Using extended runtime sessions・`start(at:)`・`notifyUser(hapticType:repeatHandler:)`）による制約:
/// - 予約できるのは36時間先まで。**同時に予約できるのは1件**（次の分は、鳴った後にこのアプリを開いたときに予約する）
/// - **予約（`start(at:)`）はこのアプリが前面のときにしか呼べない**。iPhoneから届いただけでは予約されない
///   （そのため届いたら「タップで振動を予約」の通知を出す。#1787）
/// - 時刻になるとシステムがアプリを起こし、`handle(_:)` を呼ぶ。ここで振動を鳴らさないと警告が出て、以後の予約を止められることがある
/// 予約した時刻はこのWatchとiPhoneの中だけに置き、Morrowのサーバーへは送らない。
@main
struct MorrowWatchApp: App {
    @WKApplicationDelegateAdaptor(WatchAppDelegate.self) private var appDelegate
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            WatchContentView(store: WatchAlarmStore.shared)
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                WatchAlarmStore.shared.becameActive()
                WatchLocationPermission.requestIfNeeded()
            }
        }
    }
}

final class WatchAppDelegate: NSObject, WKApplicationDelegate {
    func applicationDidFinishLaunching() {
        WatchAlarmStore.shared.start()
    }

    /// 予約した時刻にシステムがアプリを起こして渡してくる（アプリが終わっていた場合）。
    func handle(_ extendedRuntimeSession: WKExtendedRuntimeSession) {
        WatchAlarmStore.shared.adopt(extendedRuntimeSession)
    }

    /// iPhoneから予約の一覧が届くと、システムが裏で起こして渡してくる（#1787）。受け取って促す通知を出してから完了させる。
    func handle(_ backgroundTasks: Set<WKRefreshBackgroundTask>) {
        for task in backgroundTasks {
            if let connectivity = task as? WKWatchConnectivityRefreshBackgroundTask {
                WatchAlarmStore.shared.hold(connectivity)
            } else {
                task.setTaskCompletedWithSnapshot(false)
            }
        }
    }
}
