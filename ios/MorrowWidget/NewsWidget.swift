import SwiftUI
import WidgetKit

/// 注目のニュースのウィジェット（#1527）。ホーム画面の小（上位2件）と中（上位3件）。
struct NewsWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "MorrowNews", provider: NewsProvider()) { entry in
            NewsWidgetView(entry: entry)
                .containerBackground(.background, for: .widget)
                // 小は行を押し分けられないので一覧を開く。中は行の Link が優先される
                .widgetURL(WidgetNews.listURL)
        }
        .configurationDisplayName("注目のニュース")
        .description("最近のニュースのうち、暮らしへの影響が大きいものを表示します。")
        .supportedFamilies([.systemSmall, .systemMedium])
        // 小に2件を収めるため、余白は表示の側で決める
        .contentMarginsDisabled()
    }
}

struct NewsEntry: TimelineEntry {
    let date: Date
    let state: NewsState
}

struct NewsProvider: TimelineProvider {
    /// 次の更新を依頼するまでの間隔。実際に更新される間隔はiOSが決める
    private static let refresh: TimeInterval = 30 * 60
    /// 仕入れからこの時間が経った記事は出さない（サーバーの `TOPIC_LIFETIME_MS` と同じ）
    private static let lifetime: TimeInterval = 24 * 60 * 60

    func placeholder(in context: Context) -> NewsEntry {
        NewsEntry(date: Date(), state: .empty)
    }

    func getSnapshot(in context: Context, completion: @escaping (NewsEntry) -> Void) {
        Task {
            completion(NewsEntry(date: Date(), state: await Self.currentState()))
        }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<NewsEntry>) -> Void) {
        Task {
            let now = Date()
            let state = await Self.currentState()
            var entries = [NewsEntry(date: now, state: state)]

            // 更新されないまま、期間を過ぎた記事を出し続けない
            if case .news(let news, _) = state, let fetched = news.fetchedDate {
                let expiry = fetched.addingTimeInterval(Self.lifetime)
                if expiry > now {
                    entries.append(NewsEntry(date: expiry, state: .empty))
                }
            }
            completion(Timeline(entries: entries, policy: .after(now.addingTimeInterval(Self.refresh))))
        }
    }

    private static func currentState() async -> NewsState {
        guard let stored = TokenStore.read() else {
            NewsCache.clear()
            return .loggedOut
        }

        switch await NewsClient.fetch(token: stored.token) {
        case .success(let news):
            NewsCache.save(news)
            return news.items.isEmpty ? .empty : .news(news, cached: false)
        case .rejected:
            NewsCache.clear()
            return .loggedOut
        case .unavailable:
            guard let cached = NewsCache.load(owner: stored.owner) else { return .unavailable }
            let fresh = cached.fetchedDate.map { Date().timeIntervalSince($0) < lifetime } ?? false
            return fresh && !cached.items.isEmpty ? .news(cached, cached: true) : .unavailable
        }
    }
}
