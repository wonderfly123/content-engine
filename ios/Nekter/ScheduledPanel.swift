import SwiftUI

/// A cut on the calendar: when it goes out, and Unschedule. Opened from the calendar, it can
/// also be given a new time.
struct ScheduledPanel: View {
    let cut: ReelCut
    let brand: Brand
    let api: API
    let done: (String) async -> Void
    var post: CalendarPost?
    var moved: (Date) async -> Void = { _ in }

    @State private var confirming = false
    @State private var busy = false
    @State private var error: String?

    /// The post's own time wins: a moved post leaves the cut's copy of the time behind.
    private var when: String { (post?.date ?? cut.scheduledDate)?.formatted(date: .abbreviated, time: .shortened) ?? "" }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Scheduled").font(.headline)
            Text(when).font(.subheadline)
            WhereItGoes(place: cut.destination)
            // A carousel or single picture has no "Where it goes" to pick again.
            if brand.canApprove && !cut.isPicture {
                Text("To change where it goes, unschedule it and pick again in Final review.").font(.footnote).foregroundStyle(.secondary)
            }
            if let names = cut.collaborators, !names.isEmpty {
                Text("Collab with \(names.map { "@\($0)" }.joined(separator: ", "))").font(.subheadline).foregroundStyle(.secondary)
            }
            if let names = cut.userTags, !names.isEmpty {
                Text("\(cut.placement == "story" ? "Mentions" : "Tagged") \(names.map { "@\($0)" }.joined(separator: ", "))").font(.subheadline).foregroundStyle(.secondary)
            }
            if let caption = cut.caption, !caption.isEmpty, cut.placement != "story", !cut.isPictureStory { Text(caption).font(.subheadline) }
            if let post, post.queued {
                if brand.canApprove {
                    ChangeTimeButton(post: post, api: api, moved: moved).padding(.top, 8)
                } else {
                    Text("A brand admin can move it.").font(.footnote).foregroundStyle(.secondary)
                }
            }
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
