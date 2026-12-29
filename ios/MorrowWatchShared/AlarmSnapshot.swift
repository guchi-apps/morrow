import Foundation

/// Watchアプリが書き、スマートスタックのウィジェット（`MorrowWatchWidget/`）が読むアラームの一覧（#1794）。
/// 置き場はWatch上のApp Group（iPhoneのApp Groupとは共有されない）。時刻とラベルは端末内だけに置く。
nonisolated struct WatchAlarmItem: Codable, Hashable, Identifiable {
    enum Kind: String, Codable {
        /// Apple Watch向けの予約（振動で鳴らす）。
        case watch
        /// iPhoneのアラーム（AlarmKit）。表示するだけで、Watchでは予約しない。
        case phone
    }

    let id: String
    let at: Date
    let label: String
    let kind: Kind
    /// Watchで振動を予約済みか（`watch` だけ）。
    let armed: Bool
}

nonisolated enum AlarmSnapshot {
    static let suite = "group.com.gucchii.morrow.widget"
    static let key = "morrowWatchAlarmSnapshot"
    static let widgetKind = "MorrowWatchAlarm"

    static func read() -> [WatchAlarmItem] {
        guard let data = UserDefaults(suiteName: suite)?.data(forKey: key) else { return [] }
        return (try? JSONDecoder().decode([WatchAlarmItem].self, from: data)) ?? []
    }

    /// 中身が変わったときだけ書いて true を返す（ウィジェットの更新回数には限りがある）。
    static func write(_ items: [WatchAlarmItem]) -> Bool {
        guard let defaults = UserDefaults(suiteName: suite), items != read() || defaults.data(forKey: key) == nil,
              let data = try? JSONEncoder().encode(items) else { return false }
        defaults.set(data, forKey: key)
        return true
    }
}
