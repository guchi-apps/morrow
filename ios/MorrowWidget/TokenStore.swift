import Foundation
import Security

/// 本体アプリが置いたウィジェット用トークンの読み取り（#1482）。書く側は `ios/Morrow/WidgetToken.swift`。
/// グループ名・サービス名・アカウント名は両方で同じ値にする（`ios/scripts/check-consistency.mjs` が照合する）。
/// トークンで呼べるのは `POST /api/widget/weather` と `GET /api/widget/places`（#1491）だけ。
enum TokenStore {
    static let accessGroup = "6AA3WFTR94.com.gucchii.morrow.shared"
    static let service = "morrow.widget"
    static let account = "token"

    struct Stored: Codable {
        let token: String
        /// 利用者の印（サーバーの `widgetOwnerStamp()`）。控えが別の利用者のものでないかの照合に使う
        let owner: String
    }

    static func read() -> Stored? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessGroup as String: accessGroup,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data
        else { return nil }
        return try? JSONDecoder().decode(Stored.self, from: data)
    }
}
