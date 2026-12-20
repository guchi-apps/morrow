import CoreLocation

/// ウィジェットの現在地。`NSWidgetWantsLocation` と、本体アプリ側の位置情報の許可（Appの使用中は許可）が前提。
/// 取れない（許可が無い・時間切れ）ときは nil で、呼び出し側は自宅の天気にする。位置は保存しない。
///
/// CLLocationManager の delegate は生成したスレッドの run loop へ届く。タイムライン生成の非同期コンテキストは
/// run loop を持たないスレッドで動くことがあり、その場合コールバックが来ず時間切れになっていた。
/// メインスレッド（main run loop）で生成・操作するため `@MainActor` に固定する（#1490）。
@MainActor
final class WidgetLocation: NSObject, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var continuation: CheckedContinuation<CLLocation?, Never>?

    /// 呼び出し元のスレッドによらずメインで取る入口
    static func fetch() async -> CLLocation? {
        let instance = WidgetLocation()
        return await instance.current()
    }

    func current() async -> CLLocation? {
        // watchOSには `isAuthorizedForWidgetUpdates` が無い（#1796）。アプリ側の許可の状態を見る
        #if os(watchOS)
        let status = manager.authorizationStatus
        guard status == .authorizedWhenInUse || status == .authorizedAlways else { return nil }
        #else
        guard manager.isAuthorizedForWidgetUpdates else { return nil }
        #endif
        // 数分以内の位置があればそれを使う（毎回GPSを起こさない）
        if let last = manager.location, -last.timestamp.timeIntervalSinceNow < 10 * 60 { return last }
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
        return await withCheckedContinuation { continuation in
            self.continuation = continuation
            manager.requestLocation()
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(8))
                self?.finish(self?.manager.location)
            }
        }
    }

    private func finish(_ location: CLLocation?) {
        guard let continuation else { return }
        self.continuation = nil
        continuation.resume(returning: location)
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        let last = locations.last
        Task { @MainActor in self.finish(last) }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        Task { @MainActor in self.finish(self.manager.location) }
    }
}
