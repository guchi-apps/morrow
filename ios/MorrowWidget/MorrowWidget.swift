import CoreLocation
import SwiftUI
import WidgetKit

/// 今の天気のウィジェット（#1482）。ホーム画面の小・中・大と、ロック画面の横長。
@main
struct MorrowWidgetBundle: WidgetBundle {
    var body: some Widget {
        WeatherWidget()
        NewsWidget()
        ChatWidget()
        // タイマーの残り時間（#1692）。AlarmKitはiOS 26以降
        #if canImport(AlarmKit)
        if #available(iOS 26.0, *) {
            TimerLiveActivity()
        }
        #endif
    }
}

struct WeatherWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "MorrowWeather", intent: WeatherPlaceIntent.self, provider: WeatherProvider()) { entry in
            WeatherWidgetView(entry: entry)
                .containerBackground(.background, for: .widget)
                .widgetURL(entry.state.tapURL)
        }
        .configurationDisplayName("今の天気")
        .description("現在地・自宅・登録した地点の天気、雨の見通し、注意報や警報を表示します。")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular])
    }
}

struct WeatherEntry: TimelineEntry {
    let date: Date
    let state: WidgetState
}

struct WeatherProvider: AppIntentTimelineProvider {
    /// 次の更新を依頼するまでの間隔。実際に更新される間隔はiOSが決める
    private static let refresh: TimeInterval = 30 * 60
    /// 予報を取ってからこの時間が経ったら、警報の表示を引っ込める（更新されないまま古い警報を出し続けない）
    private static let warningLifetime: TimeInterval = 90 * 60

    func placeholder(in context: Context) -> WeatherEntry {
        WeatherEntry(date: Date(), state: .unavailable)
    }

    func snapshot(for configuration: WeatherPlaceIntent, in context: Context) async -> WeatherEntry {
        WeatherEntry(date: Date(), state: .unavailable)
    }

    func timeline(for configuration: WeatherPlaceIntent, in context: Context) async -> Timeline<WeatherEntry> {
        let now = Date()
        let state = await Self.currentState(placeID: configuration.selectedID)
        var entries = [WeatherEntry(date: now, state: state)]

        // 取れた予報が古くなる頃に、警報を引っ込めた表示へ切り替える
        if case .weather(let weather, let source) = state, source != .expired,
           let fetched = weather.forecastDate {
            let expiry = fetched.addingTimeInterval(Self.warningLifetime)
            if expiry > now {
                entries.append(WeatherEntry(date: expiry, state: .weather(weather, source: .expired)))
            }
        }
        return Timeline(entries: entries, policy: .after(now.addingTimeInterval(Self.refresh)))
    }

    /// `placeID` はウィジェットで選んだ地点（#1491。`here`・`home`・`place:<id>`）。位置を取るのは現在地のときだけ
    private static func currentState(placeID: String) async -> WidgetState {
        guard let stored = TokenStore.read() else {
            WeatherCache.clear()
            return .loggedOut
        }

        var location: CLLocation?
        if placeID == WidgetPlaceEntity.hereID {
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
}
