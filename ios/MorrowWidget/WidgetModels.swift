import Foundation

/// `POST /api/widget/weather` の応答（サーバーは `src/lib/widget/weather-core.ts` の `WidgetWeather`）。
/// 形を変えるときは両方を揃える。
struct WidgetWeather: Codable, Equatable {
    struct Place: Codable, Equatable {
        let name: String
        /// "here"（現在地）・"home"（自宅）・"place"（天気画面で登録した地点。#1491）
        let kind: String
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
