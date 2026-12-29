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
    func placeholder(in context: Context) -> WeatherEntry {
        WeatherEntry(date: Date(), state: .unavailable)
    }

    func snapshot(for configuration: WeatherPlaceIntent, in context: Context) async -> WeatherEntry {
        WeatherEntry(date: Date(), state: .unavailable)
    }

    func timeline(for configuration: WeatherPlaceIntent, in context: Context) async -> Timeline<WeatherEntry> {
        let now = Date()
        let state = await WeatherLoader.load(placeID: configuration.selectedID)
        let entries = WeatherLoader.entries(state, now: now).map { WeatherEntry(date: $0.date, state: $0.state) }
        return Timeline(entries: entries, policy: .after(now.addingTimeInterval(WeatherLoader.refresh)))
    }
}
