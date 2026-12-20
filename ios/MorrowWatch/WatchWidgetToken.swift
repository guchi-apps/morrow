import CoreLocation
import Foundation
import Security
import WidgetKit

/// iPhoneから受け取ったウィジェット用トークンを、文字盤の拡張（`ios/MorrowWatchWidget/`）が読めるキーチェーンへ置く（#1796）。
/// 読み取りは `ios/MorrowWeather/TokenStore.swift`。グループ名などは同じ値にする（`ios/scripts/check-consistency.mjs` が照合する）。
enum WatchWidgetToken {
    static let accessGroup = "6AA3WFTR94.com.gucchii.morrow.shared"
    static let service = "morrow.widget"
    static let account = "token"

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

    private static func currentOwner() -> String? {
        var query = baseQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data, let stored = try? JSONDecoder().decode(Stored.self, from: data)
        else { return nil }
        return stored.owner
    }

    /// 空のトークンはログアウト。文字盤の描き直しは利用者が変わったときだけ（更新の回数には予算がある）
    static func apply(token: String, owner: String) {
        let previous = currentOwner()
        SecItemDelete(baseQuery as CFDictionary)
        if !token.isEmpty, let data = try? JSONEncoder().encode(Stored(token: token, owner: owner)) {
            var query = baseQuery
            query[kSecValueData as String] = data
            query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
            SecItemAdd(query as CFDictionary, nil)
        }
        if previous != (token.isEmpty ? nil : owner) {
            WidgetCenter.shared.reloadAllTimelines()
        }
    }
}

/// 文字盤の天気が現在地を使うための許可。アプリが前面のときに、まだ聞いていなければ聞く
enum WatchLocationPermission {
    private static let manager = CLLocationManager()

    static func requestIfNeeded() {
        if manager.authorizationStatus == .notDetermined {
            manager.requestWhenInUseAuthorization()
        }
    }
}
