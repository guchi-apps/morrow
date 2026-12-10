import SwiftUI
import WidgetKit

/// ウィジェットの表示。値の組み立て（雨の見通し・警報の短い名前）はサーバーが済ませていて、ここは並べるだけ。
struct WeatherWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: WeatherEntry

    var body: some View {
        switch entry.state {
        case .loggedOut:
            MessageView(title: "Morrow", message: "アプリを開いてログインすると\n天気が出ます")
        case .unavailable:
            MessageView(title: "Morrow", message: "天気を取得できません")
        case .placeNotFound:
            MessageView(title: "Morrow", message: family == .accessoryRectangular
                ? "地点が見つかりません"
                : "地点が見つかりません\nウィジェットを編集して\n選び直してください")
        case .weather(let weather, let source):
            switch family {
            case .accessoryRectangular:
                LockView(weather: weather, source: source)
            case .systemMedium:
                MediumView(weather: weather, source: source)
            case .systemLarge:
                LargeView(weather: weather, source: source)
            default:
                SmallView(weather: weather, source: source)
            }
        }
    }
}

// MARK: - 共通の部品

private func timeText(_ date: Date?) -> String {
    guard let date else { return "--:--" }
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "ja_JP")
    formatter.dateFormat = "H:mm"
    return formatter.string(from: date)
}

private func degrees(_ value: Double?) -> String {
    guard let value else { return "--°" }
    return "\(Int(value.rounded()))°"
}

private func millimeters(_ value: Double?) -> String {
    String(format: "%.1f", value ?? 0)
}

/// 天気コード（Open-Meteo）に近いSF Symbol
private func symbol(_ code: Int?) -> String {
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
private func fetchedText(_ weather: WidgetWeather, _ source: WidgetState.Source) -> String {
    let time = timeText(weather.forecastDate)
    return source == .fresh ? time : "\(time)の情報"
}

/// 地点の種類のアイコン（#1491）。現在地・自宅・登録した地点
private func placeSymbol(_ place: WidgetWeather.Place) -> String {
    switch place.kind {
    case "home": return "house.fill"
    case "place": return "mappin.circle.fill"
    default: return "location.fill"
    }
}

private struct PlaceHeader: View {
    let weather: WidgetWeather
    let source: WidgetState.Source

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: placeSymbol(weather.place))
                .font(.system(size: 9))
                .foregroundStyle(.orange)
            Text(weather.place.kind == "home" ? "自宅" : weather.place.name)
                .font(.system(size: 12, weight: .bold))
                .lineLimit(1)
            Spacer(minLength: 2)
            Text(fetchedText(weather, source))
                .font(.system(size: 10))
                .foregroundStyle(source == .fresh ? Color.secondary : Color.orange)
                .lineLimit(1)
        }
    }
}

private struct RainLine: View {
    let weather: WidgetWeather
    var font: Font = .system(size: 12, weight: .bold)

    var body: some View {
        if let rain = weather.rain {
            Text(rain.label)
                .font(font)
                .foregroundStyle(rain.state == "dry" ? Color.secondary : Color.blue)
                .lineLimit(1)
        }
    }
}

/// 注意報・警報の札。区分は色で表し（黄=注意報・赤=警報・紫=危険警報・黒=特別警報）、名前は短くする
private struct WarningChips: View {
    let weather: WidgetWeather
    let source: WidgetState.Source
    var limit = 3

    var body: some View {
        if source != .fresh {
            // 古い値の警報は出さない（解除済みかもしれない）
            Text("警報は取得できません")
                .font(.system(size: 10))
                .foregroundStyle(.red)
        } else if weather.warnings.status == "error" {
            Text("警報は取得できません")
                .font(.system(size: 10))
                .foregroundStyle(.red)
        } else if weather.warnings.status == "ok", let items = weather.warnings.items, !items.isEmpty {
            HStack(spacing: 3) {
                ForEach(Array(items.prefix(limit).enumerated()), id: \.offset) { _, item in
                    Chip(warning: item)
                }
                if items.count > limit {
                    Text("+\(items.count - limit)")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundStyle(.secondary)
                }
            }
        } else {
            Text("注意報・警報なし")
                .font(.system(size: 10))
                .foregroundStyle(.secondary)
        }
    }

    private struct Chip: View {
        let warning: WidgetWeather.Warning

        var body: some View {
            Text(warning.name)
                .font(.system(size: 10, weight: .bold))
                .lineLimit(1)
                .padding(.horizontal, 5)
                .padding(.vertical, 1)
                .foregroundStyle(foreground)
                .background(background, in: RoundedRectangle(cornerRadius: 4))
        }

        private var background: Color {
            switch warning.level {
            case 2: return Color(red: 0.95, green: 0.91, blue: 0)
            case 3: return Color(red: 0.84, green: 0.16, blue: 0.09)
            case 4: return Color(red: 0.61, green: 0.15, blue: 0.66)
            default: return Color(red: 0.05, green: 0, blue: 0.05)
            }
        }

        private var foreground: Color {
            warning.level == 2 ? Color(red: 0.12, green: 0.11, blue: 0) : .white
        }
    }
}

/// 値を出せないときの案内。注目のニュース（`NewsWidgetView`）も使う
struct MessageView: View {
    let title: String
    let message: String

    var body: some View {
        VStack(spacing: 6) {
            Text(title).font(.system(size: 13, weight: .bold))
            Text(message)
                .font(.system(size: 12))
                .multilineTextAlignment(.center)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

private struct HourCell: View {
    let hour: WidgetWeather.Hour

    var body: some View {
        VStack(spacing: 2) {
            Text("\(hour.hour)時").font(.system(size: 10)).foregroundStyle(.secondary)
            Image(systemName: symbol(hour.code)).font(.system(size: 15)).symbolRenderingMode(.multicolor)
            Text(degrees(hour.temperature)).font(.system(size: 13, weight: .medium))
            Text((hour.precipitation ?? 0) >= 0.1 ? millimeters(hour.precipitation) : " ")
                .font(.system(size: 10))
                .foregroundStyle(.blue)
        }
        .frame(maxWidth: .infinity)
    }
}

private struct HourRow: View {
    let hours: [WidgetWeather.Hour]

    var body: some View {
        HStack(spacing: 0) {
            ForEach(Array(hours.enumerated()), id: \.offset) { _, hour in
                HourCell(hour: hour)
            }
        }
    }
}

// MARK: - サイズごと

private struct SmallView: View {
    let weather: WidgetWeather
    let source: WidgetState.Source

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            PlaceHeader(weather: weather, source: source)
            Spacer(minLength: 0)
            HStack(spacing: 6) {
                Text(degrees(weather.now.temperature)).font(.system(size: 34, weight: .light))
                Image(systemName: symbol(weather.now.code)).font(.system(size: 22)).symbolRenderingMode(.multicolor)
            }
            Text("\(weather.now.text) · \(millimeters(weather.now.precipitation))mm/h")
                .font(.system(size: 11))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
            RainLine(weather: weather)
            Spacer(minLength: 0)
            WarningChips(weather: weather, source: source, limit: 2)
        }
    }
}

private struct MediumView: View {
    let weather: WidgetWeather
    let source: WidgetState.Source

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            PlaceHeader(weather: weather, source: source)
            HStack(alignment: .center) {
                HStack(spacing: 6) {
                    Text(degrees(weather.now.temperature)).font(.system(size: 32, weight: .light))
                    Image(systemName: symbol(weather.now.code)).font(.system(size: 22)).symbolRenderingMode(.multicolor)
                    VStack(alignment: .leading, spacing: 0) {
                        Text(weather.now.text).font(.system(size: 12)).lineLimit(1)
                        Text("降水 \(millimeters(weather.now.precipitation))mm/h")
                            .font(.system(size: 10))
                            .foregroundStyle(.secondary)
                    }
                }
                Spacer(minLength: 4)
                VStack(alignment: .trailing, spacing: 3) {
                    RainLine(weather: weather)
                    WarningChips(weather: weather, source: source, limit: 2)
                }
            }
            Spacer(minLength: 0)
            HourRow(hours: Array(weather.hourly.prefix(6)))
        }
    }
}

private struct LargeView: View {
    let weather: WidgetWeather
    let source: WidgetState.Source

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            PlaceHeader(weather: weather, source: source)
            HStack(spacing: 8) {
                Text(degrees(weather.now.temperature)).font(.system(size: 46, weight: .light))
                Image(systemName: symbol(weather.now.code)).font(.system(size: 30)).symbolRenderingMode(.multicolor)
                VStack(alignment: .leading, spacing: 1) {
                    Text(weather.now.text).font(.system(size: 14))
                    Text("降水 \(millimeters(weather.now.precipitation))mm/h")
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                    HStack(spacing: 4) {
                        Text("最高 \(degrees(weather.today.max))").foregroundStyle(.orange)
                        Text("/")
                        Text("最低 \(degrees(weather.today.min))").foregroundStyle(.blue)
                        if let pop = weather.today.pop {
                            Text("· \(Int(pop.rounded()))%")
                        }
                    }
                    .font(.system(size: 11))
                    .lineLimit(1)
                }
            }
            RainLine(weather: weather, font: .system(size: 14, weight: .bold))
            WarningChips(weather: weather, source: source, limit: 4)
            Divider()
            Spacer(minLength: 0)
            HourRow(hours: Array(weather.hourly.prefix(6)))
            Spacer(minLength: 0)
            HourRow(hours: Array(weather.hourly.dropFirst(6).prefix(6)))
            Spacer(minLength: 0)
        }
    }
}

/// ロック画面。色が出ないので、警報は区分も文字で残す（「大雨・雷注意報」）
private struct LockView: View {
    let weather: WidgetWeather
    let source: WidgetState.Source

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            HStack(spacing: 3) {
                Image(systemName: placeSymbol(weather.place)).font(.system(size: 9))
                Text(weather.place.kind == "home" ? "自宅" : weather.place.name).lineLimit(1)
                Image(systemName: symbol(weather.now.code))
                Text("\(degrees(weather.now.temperature)) \(weather.now.text)").lineLimit(1)
            }
            .font(.system(size: 13, weight: .semibold))
            if let rain = weather.rain {
                Text("\(rain.state == "dry" ? "" : "☂︎ ")\(rain.label) · \(millimeters(weather.now.precipitation))mm")
                    .font(.system(size: 12))
                    .lineLimit(1)
            }
            Text(warningLine)
                .font(.system(size: 12))
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var warningLine: String {
        let time = fetchedText(weather, source)
        if source != .fresh || weather.warnings.status == "error" { return "警報は取得できません \(time)" }
        guard weather.warnings.status == "ok", let items = weather.warnings.items, !items.isEmpty else {
            return "注意報・警報なし \(time)"
        }
        let names = items.prefix(3).map(\.name).joined(separator: "・")
        let word = items.max(by: { $0.level < $1.level })?.levelWord ?? ""
        return "⚠︎ \(names)\(word) \(time)"
    }
}
