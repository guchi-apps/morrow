import CoreLocation

/// ウィジェットの現在地。`NSWidgetWantsLocation` と、本体アプリ側の位置情報の許可（Appの使用中は許可）が前提。
/// 取れない（許可が無い・時間切れ）ときは nil で、呼び出し側は自宅の天気にする。位置は保存しない。
final class WidgetLocation: NSObject, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var continuation: CheckedContinuation<CLLocation?, Never>?

    func current() async -> CLLocation? {
        guard manager.isAuthorizedForWidgetUpdates else { return nil }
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

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        finish(locations.last)
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        finish(manager.location)
    }
}
