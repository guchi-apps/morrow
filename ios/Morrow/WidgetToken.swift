import Foundation
import Security
import WidgetKit

/// ウィジェット（`ios/MorrowWidget/`。#1482）へ渡すトークンの置き場。ログイン中にWebから受け取り、キーチェーンの共有グループへ置く。
/// ウィジェット側の読み取りは `ios/MorrowWidget/TokenStore.swift`。グループ名・サービス名・アカウント名は両方で同じ値にする
/// （`ios/scripts/check-consistency.mjs` が照合する）。トークンで呼べるのは天気の取得だけで、アプリを開くたびに発行し直す（30日）。
enum WidgetToken {
    static let accessGroup = "6AA3WFTR94.com.gucchii.morrow.shared"
    static let service = "morrow.widget"
    static let account = "token"

    /// 発行し直す最短の間隔。ページを開くたびに呼ばない
    private static let minInterval: TimeInterval = 30 * 60
    private static var lastRefreshed: Date?

    private struct Stored: Codable {
        let token: String
        let owner: String
    }

    private static var baseQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessGroup as String: accessGroup,
        ]
    }

    static func currentOwner() -> String? {
        var query = baseQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data, let stored = try? JSONDecoder().decode(Stored.self, from: data)
        else { return nil }
        return stored.owner
    }

    static func save(token: String, owner: String) {
        if currentOwner() != owner { ChatWidgetBridge.clear() }
        guard let data = try? JSONEncoder().encode(Stored(token: token, owner: owner)) else { return }
        SecItemDelete(baseQuery as CFDictionary)
        var query = baseQuery
        query[kSecValueData as String] = data
        // ロック中・再起動直後でもウィジェットが読めるように
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(query as CFDictionary, nil)
        WidgetCenter.shared.reloadAllTimelines()
    }

    /// ログアウト・別アカウント・許可の取り消しでログイン画面へ戻ったとき。ウィジェットには控えも残させない
    static func remove() {
        lastRefreshed = nil
        SecItemDelete(baseQuery as CFDictionary)
        WidgetCenter.shared.reloadAllTimelines()
    }

    /// 最近発行したばかりなら発行し直さない
    static func shouldRefresh(now: Date = Date()) -> Bool {
        guard let last = lastRefreshed else { return true }
        return now.timeIntervalSince(last) >= minInterval
    }

    static func markRefreshed(now: Date = Date()) {
        lastRefreshed = now
    }
}
