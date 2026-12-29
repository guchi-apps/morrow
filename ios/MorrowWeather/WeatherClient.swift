import Foundation

/// サーバーの天気API（`src/app/api/widget/weather/route.ts`）。位置はURLではなく本文で送る（アクセスログに残さない）。
enum WeatherClient {
    static let endpoint = URL(string: "https://aide-bot.gucchii.com/api/widget/weather")!

    enum Outcome {
        case success(WidgetWeather)
        /// 401・403。ログアウト・許可の取り消し・期限切れ。控えを残さない
        case rejected
        /// 404 `place_not_found`。選んだ登録地点が削除された（#1491）。選び直しを促す
        case placeNotFound
        /// 通信失敗・5xx・503（許可を確認できなかった）。控えを使ってよい
        case unavailable
    }

    /// `place` はウィジェットで選んだ地点（`here`・`home`・`place:<id>`。サーバーの `place-select.ts` と同じ形）
    static func fetch(token: String, place: String, latitude: Double?, longitude: Double?) async -> Outcome {
        var request = URLRequest(url: endpoint, timeoutInterval: 15)
        request.httpMethod = "POST"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var body: [String: Any] = ["place": place]
        if let latitude, let longitude {
            body["latitude"] = latitude
            body["longitude"] = longitude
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
        case 404:
            let error = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            return error == "place_not_found" ? .placeNotFound : .unavailable
        default:
            return .unavailable
        }
    }
}

/// 最後に取れた値の控え（ウィジェット自身の領域。本体アプリ・サーバーには置かない）。
/// 通信できない回の表示にだけ使い、利用者の印がいまのトークンと違うものは使わない。
/// 地点ごとに分けて持つ（#1491。別の地点を選んだウィジェットに、他の地点の控えを出さない）。
enum WeatherCache {
    private static let prefix = "morrow.widget.weather"

    private static func key(_ place: String) -> String { "\(prefix).\(place)" }

    static func save(_ weather: WidgetWeather, place: String) {
        guard let data = try? JSONEncoder().encode(weather) else { return }
        UserDefaults.standard.set(data, forKey: key(place))
    }

    static func load(owner: String, place: String) -> WidgetWeather? {
        guard let data = UserDefaults.standard.data(forKey: key(place)),
              let weather = try? JSONDecoder().decode(WidgetWeather.self, from: data),
              weather.owner == owner
        else { return nil }
        return weather
    }

    static func remove(place: String) {
        UserDefaults.standard.removeObject(forKey: key(place))
    }

    /// すべての地点の控えを消す（ログアウト・許可の取り消し）。#1482の地点を分けない控えも消す
    static func clear() {
        let defaults = UserDefaults.standard
        for name in defaults.dictionaryRepresentation().keys where name == prefix || name.hasPrefix("\(prefix).") {
            defaults.removeObject(forKey: name)
        }
    }
}
