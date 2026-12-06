import Foundation

/// サーバーの天気API（`src/app/api/widget/weather/route.ts`）。位置はURLではなく本文で送る（アクセスログに残さない）。
enum WeatherClient {
    static let endpoint = URL(string: "https://aide-bot.gucchii.com/api/widget/weather")!

    enum Outcome {
        case success(WidgetWeather)
        /// 401・403。ログアウト・許可の取り消し・期限切れ。控えを残さない
        case rejected
        /// 通信失敗・5xx・503（許可を確認できなかった）。控えを使ってよい
        case unavailable
    }

    static func fetch(token: String, latitude: Double?, longitude: Double?) async -> Outcome {
        var request = URLRequest(url: endpoint, timeoutInterval: 15)
        request.httpMethod = "POST"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var body: [String: Double] = [:]
        if let latitude, let longitude {
            body = ["latitude": latitude, "longitude": longitude]
        }
        request.httpBody = try? JSONSerialization.data(withJSONObject: body)

        guard let (data, response) = try? await URLSession.shared.data(for: request),
              let http = response as? HTTPURLResponse
        else { return .unavailable }

        switch http.statusCode {
        case 200:
            guard let weather = try? JSONDecoder().decode(WidgetWeather.self, from: data) else { return .unavailable }
            return .success(weather)
        case 401, 403:
            return .rejected
        default:
            return .unavailable
        }
    }
}

/// 最後に取れた値の控え（ウィジェット自身の領域。本体アプリ・サーバーには置かない）。
/// 通信できない回の表示にだけ使い、利用者の印がいまのトークンと違うものは使わない。
enum WeatherCache {
    private static let key = "morrow.widget.weather"

    static func save(_ weather: WidgetWeather) {
        guard let data = try? JSONEncoder().encode(weather) else { return }
        UserDefaults.standard.set(data, forKey: key)
    }

    static func load(owner: String) -> WidgetWeather? {
        guard let data = UserDefaults.standard.data(forKey: key),
              let weather = try? JSONDecoder().decode(WidgetWeather.self, from: data),
              weather.owner == owner
        else { return nil }
        return weather
    }

    static func clear() {
        UserDefaults.standard.removeObject(forKey: key)
    }
}
