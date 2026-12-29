import SwiftUI

/// Watchアプリの画面（#1756）。予約の一覧・取り消し・試しの予約・鳴っている間の「止める」。
struct WatchContentView: View {
    @ObservedObject var store: WatchAlarmStore

    var body: some View {
        NavigationStack {
            List {
                if let ringing = store.ringing {
                    Section {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(ringing.label).font(.headline)
                            Text(timeText(ringing.at)).font(.caption).foregroundStyle(.secondary)
                        }
                        Button(role: .destructive) { store.stop() } label: {
                            Label("止める", systemImage: "stop.circle")
                        }
                    }
                }

                Section {
                    if store.alarms.isEmpty && store.phoneAlarms.isEmpty {
                        Text("予約はありません。iPhoneのMorrowのチャットで「Apple Watchで知らせて」と頼むと届きます。")
                            .font(.footnote)
                    }
                    ForEach(store.alarms) { alarm in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(timeText(alarm.at)).font(.headline)
                                Text(alarm.label).font(.caption2).foregroundStyle(.secondary)
                                Text(alarm.id == store.armedId ? "振動で予約済み" : "未予約（届いた通知をタップするか、このアプリを開くと予約）")
                                    .font(.caption2)
                                    .foregroundStyle(alarm.id == store.armedId ? .green : .orange)
                            }
                            Spacer()
                        }
                        .swipeActions {
                            Button(role: .destructive) { store.cancel(alarm) } label: {
                                Label("取り消す", systemImage: "trash")
                            }
                        }
                    }
                    ForEach(store.phoneAlarms) { alarm in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(timeText(alarm.at)).font(.headline)
                            Text(alarm.label).font(.caption2).foregroundStyle(.secondary)
                            Text("iPhoneで鳴ります").font(.caption2).foregroundStyle(.secondary)
                        }
                    }
                } header: {
                    Text("予約")
                } footer: {
                    Text("止めるまで振動で予約できるのは近い1件だけです。次の分は、鳴った後に届く通知をタップするか、このアプリを開くと予約されます。")
                }

                if let notice = store.notice {
                    Section { Text(notice).font(.footnote).foregroundStyle(.red) }
                }

                Section {
                    Button { store.addTest() } label: {
                        Label("1分後に試す", systemImage: "waveform")
                    }
                }
            }
            .navigationTitle("Morrow")
        }
        .sheet(item: $store.opened) { opened in
            ScrollView {
                VStack(alignment: .leading, spacing: 6) {
                    if !opened.title.isEmpty { Text(opened.title).font(.headline) }
                    Text(opened.body)
                    Text(timeText(opened.at)).font(.caption2).foregroundStyle(.secondary)
                    Text("詳しくはiPhoneのMorrowで開いてください。").font(.caption2).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .navigationTitle("通知")
        }
    }

    private func timeText(_ date: Date) -> String {
        WatchAlarmStore.timeText(date)
    }
}
