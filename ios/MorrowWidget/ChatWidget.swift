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
        if context.isPreview { return completion(placeholder(in: context)) }
        Task { completion(await current()) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<ChatEntry>) -> Void) {
        Task {
            let entry = await current()
            // iOSが再取得を遅らせても、確認済みの本文を出し続けない。
            let expiry = ChatEntry(date: entry.date.addingTimeInterval(30 * 60), text: "チャットを開く")
            completion(Timeline(entries: [entry, expiry], policy: .after(expiry.date)))
        }
    }

    private func current() async -> ChatEntry {
        let now = Date()
        guard let token = TokenStore.read() else {
            return ChatEntry(date: now, text: "アプリにログインしてください。")
        }
        guard let defaults = UserDefaults(suiteName: suite) else {
            return ChatEntry(date: now, text: "アプリを開いてチャットを確認してください。")
        }
        let hidden = ChatEntry(date: now, text: "アプリを開いてチャットを確認してください。")
        var request = URLRequest(url: URL(string: "https://aide-bot.gucchii.com/api/widget/access")!,
                                 cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
        request.setValue("Bearer \(token.token)", forHTTPHeaderField: "Authorization")
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              let http = response as? HTTPURLResponse,
              let latest = TokenStore.read(), latest.token == token.token, latest.owner == token.owner else { return hidden }
        if http.statusCode == 401 || http.statusCode == 403 {
            if defaults.dictionary(forKey: key)?["owner"] as? String == token.owner {
                defaults.removeObject(forKey: key)
            }
            return ChatEntry(date: now, text: "アプリでログイン状態を確認してください。")
        }
        guard http.statusCode == 200,
              let access = try? JSONDecoder().decode([String: String].self, from: data),
              access["owner"] == token.owner else { return hidden }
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
