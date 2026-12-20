import SwiftUI
import WidgetKit

/// 文字盤の色に染めて単色で描かれることがあるので、色が無くても形と文字で分かるようにする（#1796）。
struct WatchWeatherView: View {
    @Environment(\.widgetFamily) private var family
    let entry: WatchWeatherEntry

    var body: some View {
        if case .weather(let weather, let source) = entry.state {
            switch family {
            case .accessoryCircular:
                CircularView(weather: weather, source: source)
            case .accessoryCorner:
                CornerView(weather: weather, source: source)
            default:
                RectangularView(weather: weather, source: source)
            }
        } else {
            NoticeView(message: message)
        }
    }

    private var message: String {
        switch entry.state {
        case .loggedOut: return "iPhoneのアプリを開くと天気が出ます"
        case .placeNotFound: return "地点が見つかりません"
        default: return "天気を取得できません"
        }
    }
}

private struct NoticeView: View {
    @Environment(\.widgetFamily) private var family
    let message: String

    var body: some View {
        switch family {
        case .accessoryRectangular:
            VStack(alignment: .leading) {
                Text("Morrow").font(.headline)
                Text(message).font(.caption2).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        case .accessoryCorner:
            Image(systemName: "cloud").font(.title3).widgetLabel("Morrow")
        default:
            ZStack {
                AccessoryWidgetBackground()
                Text("—")
            }
        }
    }
}

/// 雨が降っている・降りそうなときは傘と時刻、そうでなければ天気と気温
private struct CircularView: View {
    let weather: WidgetWeather
    let source: WidgetState.Source

    private var rain: WidgetWeather.Rain? {
        guard let rain = weather.rain, rain.state != "dry", rain.short != nil else { return nil }
        return rain
    }

    var body: some View {
        ZStack {
            AccessoryWidgetBackground()
            VStack(spacing: 0) {
                Image(systemName: rain == nil ? symbol(weather.now.code) : "umbrella.fill")
                    .font(.system(size: 17))
                    .widgetAccentable()
                Text(rain?.short ?? degrees(weather.now.temperature))
                    .font(.system(size: 13, weight: .bold))
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
            }
            .opacity(source == .fresh ? 1 : 0.6)
        }
    }
}

private struct CornerView: View {
    let weather: WidgetWeather
    let source: WidgetState.Source

    private var isRaining: Bool { weather.rain?.state == "raining" }

    private var label: String {
        if source != .fresh { return "\(timeText(weather.forecastDate))の情報" }
        let temperature = degrees(weather.now.temperature)
        guard let rain = weather.rain else { return temperature }
        switch rain.state {
        case "coming": return "\(rain.label.replacingOccurrences(of: "ごろ", with: "")) \(temperature)"
        case "raining":
            // やむ時刻が予報に無いときの short は「雨」なので、足すと重なる（#1803）
            guard let short = rain.short, short != "雨" else { return "雨 \(temperature)" }
            return "\(short) 雨 \(temperature)"
        default: return "雨なし \(temperature)"
        }
    }

    var body: some View {
        Image(systemName: isRaining ? "umbrella.fill" : symbol(weather.now.code))
            .font(.title2)
            .widgetAccentable()
            .widgetLabel(label)
    }
}

private struct RectangularView: View {
    let weather: WidgetWeather
    let source: WidgetState.Source

    /// 重いものを1つだけ。古い値の警報は出さない
    private var warning: WidgetWeather.Warning? {
        guard source == .fresh, weather.warnings.status == "ok" else { return nil }
        return weather.warnings.items?.max { $0.level < $1.level }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            HStack(spacing: 3) {
                Image(systemName: placeSymbol(weather.place)).font(.system(size: 9))
                Text(weather.place.kind == "home" ? "自宅" : weather.place.name).lineLimit(1)
                Spacer(minLength: 2)
                if source != .fresh {
                    Text("\(timeText(weather.forecastDate))の情報")
                } else if let warning {
                    Text("⚠︎\(warning.name) \(degrees(weather.now.temperature))")
                } else {
                    Image(systemName: symbol(weather.now.code))
                    Text(degrees(weather.now.temperature))
                }
            }
            .font(.system(size: 11, weight: .semibold))
            .lineLimit(1)

            if let rain = weather.rain {
                HStack(spacing: 3) {
                    Image(systemName: rain.state == "dry" ? symbol(weather.now.code) : "umbrella.fill")
                    Text(rain.label)
                }
                .font(.system(size: 14, weight: .bold))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                .foregroundStyle(rain.state == "dry" ? Color.primary : Color.cyan)
                .widgetAccentable()
            }

            HStack(alignment: .bottom, spacing: 0) {
                ForEach(Array(weather.hourly.prefix(6).enumerated()), id: \.offset) { _, hour in
                    RainBar(hour: hour)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// 1時間の降水量。降らない時間は低い線にして、色が無くても高さで分かるようにする
private struct RainBar: View {
    let hour: WidgetWeather.Hour

    private var rainy: Bool { (hour.precipitation ?? 0) >= 0.1 }

    var body: some View {
        VStack(spacing: 1) {
            RoundedRectangle(cornerRadius: 1.5)
                .fill(rainy ? Color.cyan : Color.gray.opacity(0.5))
                .frame(width: 9, height: rainy ? min(14, 4 + (hour.precipitation ?? 0) * 5) : 2)
                .frame(height: 14, alignment: .bottom)
                .widgetAccentable(rainy)
            Text("\(hour.hour)")
                .font(.system(size: 9))
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity)
    }
}
