import CoreLocation
import Foundation

/// 天気を取って1コマの状態にする。iPhoneのウィジェット（#1482）とApple Watchの文字盤（#1796）が共通で使う。
enum WeatherLoader {
    /// 現在地の地点のid（`PlaceIntent.swift`・サーバーの `place-select.ts` と同じ）
    static let hereID = "here"
    /// 次の更新を依頼するまでの間隔。実際に更新される間隔はOSが決める
    static let refresh: TimeInterval = 30 * 60
    /// 予報を取ってからこの時間が経ったら、警報の表示を引っ込める（更新されないまま古い警報を出し続けない）
    private static let warningLifetime: TimeInterval = 90 * 60

    /// `placeID` はウィジェットで選んだ地点（#1491。`here`・`home`・`place:<id>`）。位置を取るのは現在地のときだけ
    static func load(placeID: String) async -> WidgetState {
        guard let stored = TokenStore.read() else {
            WeatherCache.clear()
            return .loggedOut
        }

        var location: CLLocation?
        if placeID == hereID {
            location = await WidgetLocation.fetch()
        }
        let outcome = await WeatherClient.fetch(
            token: stored.token,
            place: placeID,
            latitude: location?.coordinate.latitude,
            longitude: location?.coordinate.longitude
        )
        switch outcome {
        case .success(let weather):
            WeatherCache.save(weather, place: placeID)
            return .weather(weather, source: weather.stale ? .expired : .fresh)
        case .rejected:
            WeatherCache.clear()
            return .loggedOut
        case .placeNotFound:
            WeatherCache.remove(place: placeID)
            return .placeNotFound
        case .unavailable:
            if let cached = WeatherCache.load(owner: stored.owner, place: placeID) {
                return .weather(cached, source: .cached)
            }
            return .unavailable
        }
    }

    /// いまの表示と、取れた予報が古くなる頃に警報を引っ込めた表示
    static func entries(_ state: WidgetState, now: Date) -> [(date: Date, state: WidgetState)] {
        var entries = [(date: now, state: state)]
        if case .weather(let weather, let source) = state, source != .expired,
           let fetched = weather.forecastDate {
            let expiry = fetched.addingTimeInterval(warningLifetime)
            if expiry > now {
                entries.append((date: expiry, state: .weather(weather, source: .expired)))
            }
        }
        return entries
    }
}
