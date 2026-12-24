import SwiftUI

/// The picked brand's alerts, fetched again every minute while the Review tab is on screen, as the website's bell is.
@MainActor
final class AlertsModel: ObservableObject {
    @Published private(set) var alerts: [SystemAlert] = []
    @Published private(set) var loading = true
    @Published private(set) var failed = false

    private var brandID = ""

    func load(_ api: API, brandID: String) async {
        if brandID != self.brandID {
            self.brandID = brandID
            alerts = []
            loading = true
            failed = false
        }
        do {
            let found = try await api.alerts(brandID: brandID)
            guard brandID == self.brandID else { return }
            alerts = found
            failed = false
            loading = false
        } catch {
            // A refresh stopped because the screen changed is not a failure.
            if Task.isCancelled || (error as? URLError)?.code == .cancelled { return }
            guard brandID == self.brandID else { return }
            failed = true
            loading = false
        }
    }
}

/// The bell with the number of alerts on it.
struct AlertsBell: View {
    let count: Int
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            Image(systemName: "bell")
                .padding(.top, 2)
                .padding(.trailing, count > 0 ? 8 : 0)
                .overlay(alignment: .topTrailing) {
                    if count > 0 {
                        Text(count > 9 ? "9+" : "\(count)")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 4)
                            .frame(minWidth: 15, minHeight: 15)
                            .background(.red, in: Capsule())
                            .offset(y: -3)
                    }
                }
        }
        .accessibilityLabel(count == 0 ? "No alerts" : "\(count) alert\(count == 1 ? "" : "s")")
    }
}

/// The alerts list, with the website's words.
struct AlertsSheet: View {
    @ObservedObject var model: AlertsModel
    let brand: Brand
    let api: API
    /// A failed post was picked: the sheet closes and the calendar opens it.
    let openPost: (String) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Text("Failed jobs, expired channel connections, and posts that exhausted retries.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .listRowSeparator(.hidden)
                if model.failed { Text("Couldn't load alerts.").font(.footnote).foregroundStyle(.red) }
                if model.loading {
                    Text("Loading alerts…").font(.subheadline).foregroundStyle(.secondary)
                } else if model.alerts.isEmpty && !model.failed {
                    ContentUnavailableView("No alerts", systemImage: "exclamationmark.triangle", description: Text("The system has nothing to flag right now."))
                        .listRowSeparator(.hidden)
                }
                ForEach(model.alerts) { row($0) }
            }
            .listStyle(.plain)
            .refreshable { await model.load(api, brandID: brand.id) }
            .navigationTitle("System alerts")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .navigationDestination(for: String.self) { ChatView(threadID: $0, api: api) }
        }
        .tint(.orange)
        .task { await model.load(api, brandID: brand.id) }
    }

    private func row(_ alert: SystemAlert) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: alert.symbol)
                .foregroundStyle(.red)
                .frame(width: 22)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(alert.title).font(.subheadline.weight(.semibold))
                    if let channel = alert.channel {
                        Text(channel.capitalized)
                            .font(.caption2.weight(.medium))
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(.quaternary, in: Capsule())
                    }
                }
                Text(alert.detail).font(.footnote).foregroundStyle(.secondary).lineLimit(3)
                if let date = alert.date {
                    Text(date.formatted(date: .abbreviated, time: .shortened)).font(.caption2).foregroundStyle(.tertiary)
                }
                action(alert)
            }
        }
        .padding(.vertical, 4)
    }

    @ViewBuilder private func action(_ alert: SystemAlert) -> some View {
        switch alert.kind {
        case "post_failed":
            Button("Review") {
                openPost(alert.entityId)
                dismiss()
            }
            .buttonStyle(.bordered)
            .accessibilityLabel("Review failed post")
        case "edit_failed", "clip_not_shrunk":
            // With Chats off for the brand there is no chat to open.
            if brand.chatsEnabled ?? true {
                NavigationLink("Open chat", value: alert.entityId)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.orange)
            }
        case "channel_disconnected":
            Text("Reconnect it on the website, under Settings.").font(.caption).foregroundStyle(.secondary)
        case "job_failed":
            Text("Will retry automatically.").font(.caption).foregroundStyle(.secondary)
        default:
            EmptyView()
        }
    }
}
