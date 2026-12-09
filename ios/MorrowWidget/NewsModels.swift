import Foundation

/// `GET /api/widget/news` の応答（サーバーは `src/lib/widget/news-core.ts`）。形を変えるときは両方を揃える。
struct WidgetNews: Codable, Equatable {
    struct Item: Codable, Equatable, Identifiable {
        let id: String
        let title: String
        /// 種類の短い名前
        let category: String
        let source: String
        /// 同じ出来事を報じた記事の数
        let outlets: Int

        /// 押したときに開く記事の詳細。指定は `#` の後ろに置く（Web側の `topic-tabs.tsx` が読む）
        var url: URL {
            guard var components = URLComponents(url: WidgetNews.listURL, resolvingAgainstBaseURL: false) else {
                return WidgetNews.listURL
            }
            components.fragment = "a=\(id)"
            return components.url ?? WidgetNews.listURL
        }
    }

    /// ニュースの一覧
    static let listURL = URL(string: "https://aide-bot.gucchii.com/topics")!

    let owner: String
    /// 最後に仕入れた時刻（ISO8601）。直近24時間の記事が無ければnull
    let fetchedAt: String?
    let items: [Item]

    var fetchedDate: Date? {
        guard let fetchedAt else { return nil }
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: fetchedAt) ?? ISO8601DateFormatter().date(from: fetchedAt)
    }
}

/// 注目のニュースのウィジェットの1コマの状態
enum NewsState: Equatable {
    /// トークンが無い・サーバーに拒否された（ログアウト・許可の取り消し）
    case loggedOut
    /// 取れず、使える控えも無い
    case unavailable
    /// 直近24時間の記事が無い
    case empty
    /// `cached` は通信できず控えを使った回
    case news(WidgetNews, cached: Bool)
}
