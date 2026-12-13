import SwiftUI
import WidgetKit

struct ChatWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "MorrowChat", provider: ChatProvider()) { entry in
            ChatWidgetView(entry: entry)
                .containerBackground(.background, for: .widget)
                .widgetURL(URL(string: "https://aide-bot.gucchii.com/chat"))
        }
        .configurationDisplayName("チャット")
        .description("最近の返信を表示し、チャットを開きます。")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular])
    }
}

struct ChatEntry: TimelineEntry {
    let date: Date
    let text: String
}

struct ChatProvider: TimelineProvider {
    private let suite = "group.com.gucchii.morrow.widget"
    private let key = "chatReply"

    func placeholder(in context: Context) -> ChatEntry {
        ChatEntry(date: Date(), text: "こんにちは。何かお手伝いできることはありますか？")
    }

    func getSnapshot(in context: Context, completion: @escaping (ChatEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : current())
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<ChatEntry>) -> Void) {
        let entry = current()
        completion(Timeline(entries: [entry], policy: .after(entry.date.addingTimeInterval(30 * 60))))
    }

    private func current() -> ChatEntry {
        let now = Date()
        guard let token = TokenStore.read() else {
            return ChatEntry(date: now, text: "アプリにログインしてください。")
        }
        guard let defaults = UserDefaults(suiteName: suite) else {
            return ChatEntry(date: now, text: "アプリを開いてチャットを確認してください。")
        }
        guard let reply = defaults.dictionary(forKey: key), reply["owner"] as? String == token.owner,
              let text = reply["text"] as? String, !text.isEmpty else {
            return ChatEntry(date: now, text: "チャットを開いてメッセージを送ってみましょう。")
        }
        return ChatEntry(date: now, text: text)
    }
}

struct ChatWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: ChatEntry

    var body: some View {
        if family == .accessoryRectangular {
            Label("チャットを開く", systemImage: "bubble.left.and.bubble.right")
        } else {
            VStack(alignment: .leading, spacing: 8) {
                Text(entry.text)
                    .font(.subheadline)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .privacySensitive()
                HStack {
                    Text("メッセージを入力")
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right")
                }
                .font(.caption)
                .foregroundStyle(.blue)
                .padding(8)
                .background(.blue.opacity(0.08), in: Capsule())
            }
        }
    }
}
