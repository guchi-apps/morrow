import SwiftUI
import WidgetKit

/// 今の天気のウィジェット（#1482）。ホーム画面の小・中・大と、ロック画面の横長。
@main
struct MorrowWidgetBundle: WidgetBundle {
    var body: some Widget {
        WeatherWidget()
    }
}

struct WeatherWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "MorrowWeather", provider: WeatherProvider()) { entry in
            WeatherWidgetView(entry: entry)
                .containerBackground(.background, for: .widget)
                .widgetURL(URL(string: "https://aide-bot.gucchii.com/weather"))
        }
        .configurationDisplayName("今の天気")
        .description("現在地の天気・雨の見通し・注意報や警報を表示します。")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular])
    }
}

struct WeatherEntry: TimelineEntry {
    let date: Date
    let state: WidgetState
}

struct WeatherProvider: TimelineProvider {
    /// 次の更新を依頼するまでの間隔。実際に更新される間隔はiOSが決める
    private static let refresh: TimeInterval = 30 * 60
    /// 予報を取ってからこの時間が経ったら、警報の表示を引っ込める（更新されないまま古い警報を出し続けない）
    private static let warningLifetime: TimeInterval = 90 * 60

    func placeholder(in context: Context) -> WeatherEntry {
        WeatherEntry(date: Date(), state: .unavailable)
    }

    func getSnapshot(in context: Context, completion: @escaping (WeatherEntry) -> Void) {
        completion(WeatherEntry(date: Date(), state: .unavailable))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<WeatherEntry>) -> Void) {
        Task {
            let now = Date()
            let state = await Self.currentState()
            var entries = [WeatherEntry(date: now, state: state)]

            // 取れた予報が古くなる頃に、警報を引っ込めた表示へ切り替える
            if case .weather(let weather, let source) = state, source != .expired,
               let fetched = weather.forecastDate {
                let expiry = fetched.addingTimeInterval(Self.warningLifetime)
                if expiry > now {
                    entries.append(WeatherEntry(date: expiry, state: .weather(weather, source: .expired)))
                }
            }
            completion(Timeline(entries: entries, policy: .after(now.addingTimeInterval(Self.refresh))))
        }
    }

    private static func currentState() async -> WidgetState {
        guard let stored = TokenStore.read() else {
            WeatherCache.clear()
            return .loggedOut
        }

        let location = await WidgetLocation().current()
        let outcome = await WeatherClient.fetch(
            token: stored.token,
            latitude: location?.coordinate.latitude,
            longitude: location?.coordinate.longitude
        )
        switch outcome {
        case .success(let weather):
            WeatherCache.save(weather)
            return .weather(weather, source: weather.stale ? .expired : .fresh)
        case .rejected:
            WeatherCache.clear()
            return .loggedOut
        case .unavailable:
            if let cached = WeatherCache.load(owner: stored.owner) {
                return .weather(cached, source: .cached)
            }
            return .unavailable
        }
    }
}
