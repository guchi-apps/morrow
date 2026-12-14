#if canImport(AlarmKit)
import ActivityKit
import AlarmKit
import SwiftUI
import WidgetKit

/// タイマー（#1674）の残り時間を、ロック画面とDynamic Islandに出すライブアクティビティ（#1692）。
/// 始めるのも終えるのもAlarmKit（`AlarmProvider.swift` がカウントダウンで予約する）。こちらは描くだけ。
/// 一時停止は置かない（本体が終了時刻を控えてチャットの残り時間を出しているため、止められるとずれる）。
@available(iOS 26.0, *)
struct TimerLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: AlarmAttributes<MorrowAlarmMetadata>.self) { context in
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Label { TimerTitle(attributes: context.attributes) } icon: { Image(systemName: "timer") }
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(context.attributes.tintColor)
                    Spacer()
                    Text("Morrow").font(.caption).foregroundStyle(.secondary)
                }
                TimerRemaining(mode: context.state.mode)
                    .font(.system(size: 44, weight: .semibold))
                TimerProgress(mode: context.state.mode)
                    .tint(context.attributes.tintColor)
            }
            .padding(16)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Label { TimerTitle(attributes: context.attributes) } icon: { Image(systemName: "timer") }
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(context.attributes.tintColor)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    TimerRemaining(mode: context.state.mode)
                        .font(.title.weight(.semibold))
                        .multilineTextAlignment(.trailing)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    TimerProgress(mode: context.state.mode)
                        .tint(context.attributes.tintColor)
                }
            } compactLeading: {
                Image(systemName: "timer").foregroundStyle(context.attributes.tintColor)
            } compactTrailing: {
                // 幅を指定しないと、数え下げる文字がDynamic Islandを横いっぱいに広げる
                TimerRemaining(mode: context.state.mode)
                    .foregroundStyle(context.attributes.tintColor)
                    .multilineTextAlignment(.trailing)
                    .frame(maxWidth: 56)
            } minimal: {
                Image(systemName: "timer").foregroundStyle(context.attributes.tintColor)
            }
            .keylineTint(context.attributes.tintColor)
        }
    }
}

@available(iOS 26.0, *)
private struct TimerTitle: View {
    let attributes: AlarmAttributes<MorrowAlarmMetadata>

    var body: some View {
        if let title = attributes.presentation.countdown?.title {
            Text(title).lineLimit(1)
        } else {
            Text("タイマー")
        }
    }
}

@available(iOS 26.0, *)
private struct TimerRemaining: View {
    let mode: AlarmPresentationState.Mode

    var body: some View {
        switch mode {
        case .countdown(let countdown):
            // 範囲の始まりが終わりより後だと落ちるので、早い方を始まりにする
            Text(timerInterval: min(countdown.startDate, countdown.fireDate)...countdown.fireDate, countsDown: true)
                .monospacedDigit()
        case .paused(let paused):
            let rest = max(0, paused.totalCountdownDuration - paused.previouslyElapsedDuration)
            Text(Duration.seconds(rest), format: .time(pattern: .minuteSecond)).monospacedDigit()
        default:
            Text("0:00").monospacedDigit()
        }
    }
}

@available(iOS 26.0, *)
private struct TimerProgress: View {
    let mode: AlarmPresentationState.Mode

    var body: some View {
        if case .countdown(let countdown) = mode {
            ProgressView(
                timerInterval: min(countdown.startDate, countdown.fireDate)...countdown.fireDate,
                countsDown: true,
                label: { EmptyView() },
                currentValueLabel: { EmptyView() }
            )
        }
    }
}
#endif
