import Foundation

// iPhoneのウィジェットとApple Watchの文字盤（#1796）が共通で使う整形。

func timeText(_ date: Date?) -> String {
    guard let date else { return "--:--" }
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "ja_JP")
    formatter.dateFormat = "H:mm"
    return formatter.string(from: date)
}

func degrees(_ value: Double?) -> String {
    guard let value else { return "--°" }
    return "\(Int(value.rounded()))°"
}

func millimeters(_ value: Double?) -> String {
    String(format: "%.1f", value ?? 0)
}

/// 天気コード（Open-Meteo）に近いSF Symbol
func symbol(_ code: Int?) -> String {
    switch code {
    case 0: return "sun.max.fill"
    case 1, 2: return "cloud.sun.fill"
    case 3: return "cloud.fill"
    case 45, 48: return "cloud.fog.fill"
    case 51, 53, 55, 56, 57: return "cloud.drizzle.fill"
    case 61, 63, 66, 67: return "cloud.rain.fill"
    case 65, 82: return "cloud.heavyrain.fill"
    case 80, 81: return "cloud.rain.fill"
    case 71, 73, 75, 77, 85, 86: return "cloud.snow.fill"
    case 95, 96, 99: return "cloud.bolt.rain.fill"
    default: return "questionmark.circle"
    }
}

/// 取得時刻の表示。控え・古い値のときは「◯時の情報」にして、いまの値でないことを分かるようにする
func fetchedText(_ weather: WidgetWeather, _ source: WidgetState.Source) -> String {
    let time = timeText(weather.forecastDate)
    return source == .fresh ? time : "\(time)の情報"
}

/// 地点の種類のアイコン（#1491）。現在地・自宅・登録した地点
func placeSymbol(_ place: WidgetWeather.Place) -> String {
    switch place.kind {
    case "home": return "house.fill"
    case "place": return "mappin.circle.fill"
    default: return "location.fill"
    }
}
