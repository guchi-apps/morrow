import AppIntents
import SwiftUI
import WidgetKit

/// Apple Watchの文字盤・スマートスタックに出す天気（#1796）。丸型・角・横長。
/// 値はiPhoneのウィジェットと同じ `POST /api/widget/weather` を、iPhoneから受け取ったトークンでWatchが直接取る。
@main
struct MorrowWatchWidgetBundle: WidgetBundle {
    var body: some Widget {
        WatchWeatherWidget()
    }
}

struct WatchWeatherWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "MorrowWatchWeather", intent: WatchPlaceIntent.self, provider: WatchWeatherProvider()) { entry in
            WatchWeatherView(entry: entry)
                .containerBackground(.clear, for: .widget)
        }
        .configurationDisplayName("天気")
        .description("現在地や自宅の天気と雨の見通しを表示します。")
        .supportedFamilies([.accessoryCircular, .accessoryCorner, .accessoryRectangular])
    }
}

enum WatchPlace: String, AppEnum {
    case here
    case home

    static let typeDisplayRepresentation: TypeDisplayRepresentation = "地点"
    static let caseDisplayRepresentations: [WatchPlace: DisplayRepresentation] = [.here: "現在地", .home: "自宅"]
}

struct WatchPlaceIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "地点"

    @Parameter(title: "地点", default: .here)
    var place: WatchPlace

    init() {}

    init(place: WatchPlace) {
        self.place = place
    }
}

struct WatchWeatherEntry: TimelineEntry {
    let date: Date
    let state: WidgetState
}

struct WatchWeatherProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> WatchWeatherEntry {
        WatchWeatherEntry(date: Date(), state: .unavailable)
    }

    func snapshot(for configuration: WatchPlaceIntent, in context: Context) async -> WatchWeatherEntry {
        WatchWeatherEntry(date: Date(), state: .unavailable)
    }

    func timeline(for configuration: WatchPlaceIntent, in context: Context) async -> Timeline<WatchWeatherEntry> {
        let now = Date()
        let state = await WeatherLoader.load(placeID: configuration.place.rawValue)
        let entries = WeatherLoader.entries(state, now: now).map { WatchWeatherEntry(date: $0.date, state: $0.state) }
        return Timeline(entries: entries, policy: .after(now.addingTimeInterval(WeatherLoader.refresh)))
    }

    /// 文字盤の編集で選べる候補（watchOS 11は候補からしか選べない）
    func recommendations() -> [AppIntentRecommendation<WatchPlaceIntent>] {
        [
            AppIntentRecommendation(intent: WatchPlaceIntent(place: .here), description: "現在地の天気"),
            AppIntentRecommendation(intent: WatchPlaceIntent(place: .home), description: "自宅の天気"),
        ]
    }
}
