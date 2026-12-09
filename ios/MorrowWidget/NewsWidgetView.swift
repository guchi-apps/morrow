import SwiftUI
import UIKit
import WidgetKit

/// 注目のニュースの表示。選ぶ・並べる順はサーバーが決めていて、ここは並べるだけ。
struct NewsWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: NewsEntry

    var body: some View {
        switch entry.state {
        case .loggedOut:
            MessageView(title: "Morrow", message: "アプリを開いて\nログインすると\nニュースが出ます")
        case .unavailable:
            MessageView(title: "ニュース", message: "ニュースを\n取得できません")
        case .empty:
            MessageView(title: "ニュース", message: "直近24時間の\nニュースはありません")
        case .news(let news, let cached):
            if family == .systemMedium {
                NewsList(news: news, cached: cached, limit: 3) { item in
                    Link(destination: item.url) { MediumRow(item: item) }
                }
                .padding(15)
            } else {
                NewsList(news: news, cached: cached, limit: 2) { item in
                    SmallRow(item: item)
                }
                .padding(12)
            }
        }
    }
}

// `globals.css` の `--topic`・`--accent` と同じ色
private let topicColor = Color(UIColor { traits in
    traits.userInterfaceStyle == .dark
        ? UIColor(red: 0.616, green: 0.733, blue: 0.878, alpha: 1)
        : UIColor(red: 0.231, green: 0.357, blue: 0.490, alpha: 1)
})
private let accentColor = Color(UIColor { traits in
    traits.userInterfaceStyle == .dark
        ? UIColor(red: 1, green: 0.510, blue: 0.384, alpha: 1)
        : UIColor(red: 0.784, green: 0.314, blue: 0.235, alpha: 1)
})

/// 仕入れた時刻。昨日の仕入れ・控えの値は、いまのニュースでないことが分かるようにする
private func fetchedText(_ date: Date?, cached: Bool) -> String {
    guard let date else { return "" }
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "ja_JP")
    formatter.dateFormat = "H:mm"
    let day = Calendar.current.isDateInToday(date) ? "" : "昨日 "
    return "\(day)\(formatter.string(from: date))\(cached ? "の情報" : "")"
}

/// 見出しと、残りの高さを等分した行
private struct NewsList<Row: View>: View {
    let news: WidgetNews
    let cached: Bool
    let limit: Int
    @ViewBuilder let row: (WidgetNews.Item) -> Row

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                Text("注目のニュース")
                    .font(.system(size: 12, weight: .bold))
                    .foregroundStyle(topicColor)
                    .lineLimit(1)
                Spacer(minLength: 2)
                Text(fetchedText(news.fetchedDate, cached: cached))
                    .font(.system(size: 10))
                    .foregroundStyle(cached ? Color.orange : Color.secondary)
                    .lineLimit(1)
            }
            ForEach(Array(news.items.prefix(limit).enumerated()), id: \.element.id) { index, item in
                if index > 0 { Divider() }
                row(item)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }
}

/// 小。種類名は見出しの行頭に入れ、1件を最大3行にする
private struct SmallRow: View {
    let item: WidgetNews.Item

    var body: some View {
        let category = Text(item.category)
            .font(.system(size: 10, weight: .bold))
            .foregroundStyle(topicColor)
        Text("\(category) \(item.title)")
            .font(.system(size: 12, weight: .bold))
            .lineLimit(3)
    }
}

private struct MediumRow: View {
    let item: WidgetNews.Item

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(item.title)
                .font(.system(size: 12.5, weight: .bold))
                .foregroundStyle(Color.primary)
                .lineLimit(1)
            HStack(spacing: 4) {
                Text(item.category).fontWeight(.bold).foregroundStyle(topicColor)
                Text("・").foregroundStyle(.secondary)
                if item.outlets > 1 {
                    Text("\(item.outlets)社が報道").fontWeight(.bold).foregroundStyle(accentColor)
                } else {
                    Text(item.source).foregroundStyle(.secondary)
                }
            }
            .font(.system(size: 10))
            .lineLimit(1)
        }
    }
}
