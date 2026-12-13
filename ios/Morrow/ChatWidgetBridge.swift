import Foundation
import WebKit
import WidgetKit

/// 本体で表示した返信だけを共有する。保存する内容は最小限にし、利用者の印と照合する。
final class ChatWidgetBridge: NSObject, WKScriptMessageHandlerWithReply {
    static let handlerName = "morrowChatWidget"
    static let suite = "group.com.gucchii.morrow.widget"
    static let key = "chatReply"

    static func clear() {
        UserDefaults(suiteName: suite)?.removeObject(forKey: key)
        WidgetCenter.shared.reloadTimelines(ofKind: "MorrowChat")
    }

    func userContentController(
        _ userContentController: WKUserContentController, didReceive message: WKScriptMessage
    ) async -> (Any?, String?) {
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, origin.protocol == AppConfig.baseURL.scheme,
              origin.host == AppConfig.baseURL.host,
              let owner = WidgetToken.currentOwner(),
              let body = message.body as? [String: Any], let text = body["text"] as? String,
              let defaults = UserDefaults(suiteName: Self.suite)
        else { return (["status": "unavailable"], nil) }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return (["status": "rejected"], nil) }
        let value = String(trimmed.prefix(500))
        if let old = defaults.dictionary(forKey: Self.key), old["text"] as? String == value,
           old["owner"] as? String == owner { return (["status": "ok"], nil) }
        defaults.set(["text": value, "owner": owner], forKey: Self.key)
        WidgetCenter.shared.reloadTimelines(ofKind: "MorrowChat")
        return (["status": "ok"], nil)
    }
}
