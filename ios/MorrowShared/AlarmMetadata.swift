#if canImport(AlarmKit)
import AlarmKit
import SwiftUI

/// アラーム・タイマーに添える情報。今は持たない（AlarmKitの型の都合で必要）。
/// 本体アプリが予約し、ウィジェット拡張がライブアクティビティ（#1692）を描くので、両方のターゲットに入れる。
@available(iOS 26.0, *)
nonisolated struct MorrowAlarmMetadata: AlarmMetadata {
    /// 差し色（本体の `AccentColor` と同じ値。`check-consistency.mjs` が照合する）。
    /// ウィジェット拡張にはアセットカタログが無いので、資産名ではなく値で持つ。
    static let tint = Color(red: 0xC8 / 255.0, green: 0x50 / 255.0, blue: 0x3C / 255.0)
}
#endif
