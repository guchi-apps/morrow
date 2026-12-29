import SwiftUI
import WidgetKit

/// Apple Watchのスマートスタックに、次のアラームを出すウィジェット（#1794）。
/// 中身はWatchアプリが書いた一覧（`AlarmSnapshot`）だけで、サーバーへは問い合わせない。押すとWatchのMorrowが開き、
/// 未予約のWatch向けの分はそこで振動が予約される。
@main
struct MorrowWatchWidgetBundle: WidgetBundle {
    var body: some Widget {
        NextAlarmWidget()
        // 天気（#1796。`WatchWeatherWidget.swift`）
        WatchWeatherWidget()
    }
}

struct NextAlarmWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: AlarmSnapshot.widgetKind, provider: NextAlarmProvider()) { entry in
            NextAlarmView(entry: entry)
                .containerBackground(for: .widget) {
                    Color(red: 0x2C / 255.0, green: 0x1A / 255.0, blue: 0x17 / 255.0)
                }
        }
        .configurationDisplayName("アラーム")
        .description("次に鳴るアラームを表示します。")
        .supportedFamilies([.accessoryRectangular])
    }
}

struct NextAlarmEntry: TimelineEntry {
    let date: Date
    /// この時点より先のアラーム（時刻順）。
    let upcoming: [WatchAlarmItem]
    let relevance: TimelineEntryRelevance?
}

struct NextAlarmProvider: TimelineProvider {
    /// 鳴るこの時間前から、スマートスタックの上の方へ出やすくする（並び順はwatchOSが決める）。
    private static let lead: TimeInterval = 60 * 60
    /// スマートアラームを予約できる先の上限（`WatchAlarmStore.maxAhead` と同じ36時間）。
    static let maxAhead: TimeInterval = 36 * 60 * 60

    func placeholder(in context: Context) -> NextAlarmEntry {
        let item = WatchAlarmItem(id: "placeholder", at: Date().addingTimeInterval(8 * 60 * 60), label: "起床", kind: .watch, armed: true)
        return NextAlarmEntry(date: Date(), upcoming: [item], relevance: nil)
    }

    func getSnapshot(in context: Context, completion: @escaping (NextAlarmEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : entry(at: Date(), items: AlarmSnapshot.read()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<NextAlarmEntry>) -> Void) {
        let now = Date()
        let items = AlarmSnapshot.read()
        // 表示が変わる時刻: 鳴る時刻（過ぎた分を落とす）・その1時間前・36時間前・日付の変わり目（「今日」「明日」）
        var dates: Set<Date> = [now]
        let calendar = Calendar.current
        for item in items {
            dates.formUnion([item.at, item.at.addingTimeInterval(-Self.lead), item.at.addingTimeInterval(-Self.maxAhead)])
        }
        var midnight = calendar.startOfDay(for: now)
        for _ in 0..<8 {
            guard let next = calendar.date(byAdding: .day, value: 1, to: midnight) else { break }
            midnight = next
            dates.insert(next)
        }
        let entries = dates.filter { $0 >= now }.sorted().map { entry(at: $0, items: items) }
        completion(Timeline(entries: entries, policy: .atEnd))
    }

    private func entry(at date: Date, items: [WatchAlarmItem]) -> NextAlarmEntry {
        let upcoming = items.filter { $0.at > date }.sorted { $0.at < $1.at }
        var relevance = TimelineEntryRelevance(score: 0)
        if let next = upcoming.first, next.at.timeIntervalSince(date) <= Self.lead {
            relevance = TimelineEntryRelevance(score: 100, duration: next.at.timeIntervalSince(date))
        }
        return NextAlarmEntry(date: date, upcoming: upcoming, relevance: relevance)
    }
}

struct NextAlarmView: View {
    let entry: NextAlarmEntry

    private let tint = Color(red: 0xF0 / 255.0, green: 0x82 / 255.0, blue: 0x70 / 255.0)

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            if let next = entry.upcoming.first {
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Image(systemName: "alarm").font(.caption).foregroundStyle(tint).widgetAccentable()
                    Text(dayText(next.at)).font(.caption)
                    Text(timeText(next.at)).font(.title3.bold().monospacedDigit())
                }
                Text(next.label).font(.caption)
                status(next)
            } else {
                Label("アラーム", systemImage: "alarm").font(.headline).widgetAccentable()
                Text("予約はありません").font(.caption).foregroundStyle(.secondary)
            }
        }
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func status(_ next: WatchAlarmItem) -> some View {
        let text: String
        let color: Color
        if next.kind == .phone {
            (text, color) = ("iPhoneで鳴ります", .secondary)
        } else if next.armed {
            (text, color) = ("Watchで振動 予約済み", .green)
        } else if next.at.timeIntervalSince(entry.date) <= NextAlarmProvider.maxAhead {
            (text, color) = ("タップして振動を予約", .yellow)
        } else {
            (text, color) = ("36時間前から振動を予約", .secondary)
        }
        let others = entry.upcoming.count - 1
        return Text(others > 0 ? "\(text)・ほか\(others)件" : text)
            .font(.caption2)
            .foregroundStyle(color)
    }

    private func dayText(_ date: Date) -> String {
        let calendar = Calendar.current
        if calendar.isDate(date, inSameDayAs: entry.date) { return "今日" }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: entry.date),
           calendar.isDate(date, inSameDayAs: tomorrow) { return "明日" }
        return format(date, "M/d(E)")
    }

    private func timeText(_ date: Date) -> String {
        format(date, "H:mm")
    }

    private func format(_ date: Date, _ pattern: String) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "ja_JP")
        formatter.dateFormat = pattern
        return formatter.string(from: date)
    }
}
