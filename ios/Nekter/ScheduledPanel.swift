import SwiftUI

/// A cut on the calendar: when it goes out, and Unschedule.
struct ScheduledPanel: View {
    let cut: ReelCut
    let brand: Brand
    let api: API
    let done: (String) async -> Void

    @State private var confirming = false
    @State private var busy = false
    @State private var error: String?

    private var when: String {
        guard let text = cut.scheduledFor,
              let date = (try? Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))) ?? (try? Date(text, strategy: .iso8601))
        else { return "" }
        return date.formatted(date: .abbreviated, time: .shortened)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Scheduled").font(.headline)
            Text("\(when) · \(cut.placementLabel). See the Calendar.").font(.subheadline).foregroundStyle(.secondary)
            if let names = cut.collaborators, !names.isEmpty {
                Text("Collab with \(names.map { "@\($0)" }.joined(separator: ", "))").font(.subheadline).foregroundStyle(.secondary)
            }
            if let names = cut.userTags, !names.isEmpty {
                Text("\(cut.placement == "story" ? "Mentions" : "Tagged") \(names.map { "@\($0)" }.joined(separator: ", "))").font(.subheadline).foregroundStyle(.secondary)
            }
            if let caption = cut.caption, !caption.isEmpty, cut.placement != "story", !cut.isPictureStory { Text(caption).font(.subheadline) }
            if brand.canApprove {
                Button { confirming = true } label: {
                    HStack {
                        if busy { ProgressView() }
                        Text("Unschedule")
                    }
                    .frame(maxWidth: .infinity, minHeight: 32)
                }
                .buttonStyle(.bordered)
                .disabled(busy)
                .padding(.top, 8)
                Text("Takes it off the calendar and back to Final review.").font(.footnote).foregroundStyle(.secondary)
                if let error { Text(error).font(.footnote).foregroundStyle(.red) }
            }
        }
        .confirmationDialog("Unschedule this post?", isPresented: $confirming, titleVisibility: .visible) {
            Button("Unschedule", role: .destructive) { Task { await unschedule() } }
        }
    }

    private func unschedule() async {
        busy = true
        error = nil
        do {
            try await api.unscheduleCut(ref: cut.ref)
            await done("Unscheduled. It's back in Final review.")
        } catch {
            self.error = error.localizedDescription
        }
        busy = false
    }
}
