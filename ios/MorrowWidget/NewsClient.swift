import Foundation

/// サーバーのニュースAPI（`src/app/api/widget/news/route.ts`）。
enum NewsClient {
    static let endpoint = URL(string: "https://aide-bot.gucchii.com/api/widget/news")!

    enum Outcome {
        case success(WidgetNews)
        /// 401・403。ログアウト・許可の取り消し・期限切れ。控えを残さない
        case rejected
        /// 通信失敗・5xx・503（許可を確認できなかった）。控えを使ってよい
        case unavailable
    }

    static func fetch(token: String) async -> Outcome {
        var request = URLRequest(url: endpoint, timeoutInterval: 15)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")

        guard let (data, response) = try? await URLSession.shared.data(for: request),
              let http = response as? HTTPURLResponse
        else { return .unavailable }

        switch http.statusCode {
        case 200:
            guard let news = try? JSONDecoder().decode(WidgetNews.self, from: data) else { return .unavailable }
            return .success(news)
        case 401, 403:
            return .rejected
        default:
            return .unavailable
        }
    }
}

/// 最後に取れた値の控え（ウィジェット自身の領域）。通信できない回の表示にだけ使い、
/// 利用者の印がいまのトークンと違うものは使わない。
enum NewsCache {
    private static let key = "morrow.widget.news"

    static func save(_ news: WidgetNews) {
        guard let data = try? JSONEncoder().encode(news) else { return }
        UserDefaults.standard.set(data, forKey: key)
    }

    static func load(owner: String) -> WidgetNews? {
        guard let data = UserDefaults.standard.data(forKey: key),
              let news = try? JSONDecoder().decode(WidgetNews.self, from: data),
              news.owner == owner
        else { return nil }
        return news
    }

    static func clear() {
        UserDefaults.standard.removeObject(forKey: key)
    }
}
