import Foundation

/// `POST /api/widget/weather` の応答（サーバーは `src/lib/widget/weather-core.ts` の `WidgetWeather`）。
/// 形を変えるときは両方を揃える。
struct WidgetWeather: Codable, Equatable {
    struct Place: Codable, Equatable {
        let name: String
        /// "here"（現在地）・"home"（自宅）・"place"（天気画面で登録した地点。#1491）
        let kind: String
        /// タップで天気画面を開くための座標（小数2桁。#1503）。このフィールドを持たない古い控えでは nil
        let latitude: Double?
        let longitude: Double?
    }

    struct Now: Codable, Equatable {
        let code: Int?
        let text: String
        let temperature: Double?
        let precipitation: Double?
        let pop: Double?
    }

    struct Today: Codable, Equatable {
        let max: Double?
        let min: Double?
        let pop: Double?
    }

    struct Rain: Codable, Equatable {
        /// "raining" / "coming" / "dry"
        let state: String
        let label: String
        /// Watchの丸型向けの短い表記（「15時〜」「〜17時」。#1796）。古い控えには無い
        let short: String?
    }

    struct Hour: Codable, Equatable {
        let hour: Int
        let code: Int?
        let temperature: Double?
        let precipitation: Double?
        let pop: Double?
    }

    struct Warning: Codable, Equatable {
        let name: String
        /// 2=注意報 3=警報 4=危険警報 5=特別警報
        let level: Int
        let levelWord: String
    }

    struct Warnings: Codable, Equatable {
        /// "ok" / "outside" / "error"
        let status: String
        let items: [Warning]?
    }

    let owner: String
    let place: Place
    /// 予報を取った時刻（ISO8601）。取り直しに失敗して古い控えを返した回は、その控えを取った時刻
    let forecastAt: String
    let stale: Bool
    let now: Now
    let today: Today
    let rain: Rain?
    let hourly: [Hour]
    let warnings: Warnings

    var forecastDate: Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: forecastAt) ?? ISO8601DateFormatter().date(from: forecastAt)
    }
}

/// ウィジェットの1コマの状態
enum WidgetState: Equatable {
    /// トークンが無い・サーバーに拒否された（ログアウト・許可の取り消し）
    case loggedOut
    /// 取れず、使える控えも無い
    case unavailable
    /// 選んだ登録地点が削除された（#1491）。ウィジェットの編集で選び直してもらう
    case placeNotFound
    /// `source` は値の出どころ。`cached` は通信できず控えを使った回で、警報は出さない
    case weather(WidgetWeather, source: Source)

    enum Source: Equatable {
        case fresh
        case cached
        /// 取ってから時間が経ち、警報の表示を引っ込めた
        case expired
    }
}

extension WidgetState {
    /// ウィジェットを押したときに開く天気画面（#1503）。サーバーの `place-input.ts` の `weatherHref()`・`hereHref()` と形を揃える。
    /// 座標が無い（取れなかった・古い控え）ときは、従来どおり `/weather`
    var tapURL: URL {
        let base = "https://aide-bot.gucchii.com/weather"
        guard case .weather(let weather, _) = self,
              let latitude = weather.place.latitude, let longitude = weather.place.longitude,
              var components = URLComponents(string: base)
        else { return URL(string: base)! }
        let coordinates = [
            URLQueryItem(name: "lat", value: String(format: "%.2f", latitude)),
            URLQueryItem(name: "lon", value: String(format: "%.2f", longitude)),
        ]
        if weather.place.kind == "here" {
            components.queryItems = [URLQueryItem(name: "here", value: "1")] + coordinates
        } else {
            components.queryItems = [URLQueryItem(name: "n", value: weather.place.name)] + coordinates
        }
        return components.url ?? URL(string: base)!
    }
}
