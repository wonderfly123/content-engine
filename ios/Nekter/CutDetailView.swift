import SwiftUI

/// One cut opened: the video or pictures, and under them what its stage offers.
struct CutDetailView: View {
    @ObservedObject var model: ReviewModel
    let ref: String
    /// The list it was opened from.
    let page: ReviewPage
    let brand: Brand
    let api: API
    let done: (String) async -> Void
    let close: () -> Void
    /// Set when opened from the calendar: its post, and what to do once it has a new time.
    var post: CalendarPost?
    var moved: (Date) async -> Void = { _ in }
    /// The whole screen's height, which the keyboard does not change.
    @State private var screenHeight: CGFloat = 800
    /// Kept here without being watched, so the video's clock does not redraw the whole screen.
    @StateObject private var video = VideoHolder()

    private var cut: ReelCut? { model.cuts.first { $0.ref == ref && $0.listed(on: page) && $0.canOpen } }

    var body: some View {
        ScrollView {
            if let cut {
                VStack(alignment: .leading, spacing: 16) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(cut.title).font(.title3.bold())
                        Text("\(humanizeJob(cut.job)) · \(cut.subtitle)").font(.subheadline).foregroundStyle(.secondary)
                    }
                    if cut.isPicture { SlidePager(cut: cut, api: api) } else { LoopVideo(cut: cut, api: api, maxHeight: screenHeight * 0.7, player: video.player) }
                    panel(cut).id("\(cut.ref)-\(cut.stage)")
                }
                .padding(16)
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .background {
            Color.clear
                .ignoresSafeArea()
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { screenHeight = $0 }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        // The cut left this list (approved or sent back somewhere else): the screen closes, as on the website.
        .onChange(of: cut == nil) { if cut == nil { close() } }
    }

    @ViewBuilder private func panel(_ cut: ReelCut) -> some View {
        if cut.inFirstReview {
            FirstReviewPanel(cut: cut, brand: brand, api: api, video: video.player, done: done)
        } else if cut.stage == "final_review" {
            FinalReviewPanel(cut: cut, brand: brand, api: api, done: done, lost: { model.saveError = $0 })
        } else if cut.stage == "scheduled" {
            ScheduledPanel(cut: cut, brand: brand, api: api, done: done, post: post, moved: moved)
        } else {
            VStack(alignment: .leading, spacing: 8) {
                Text("With the editor").font(.headline)
                Text(cut.editorStatus).font(.subheadline).foregroundStyle(.secondary)
            }
        }
    }
}

@MainActor
private final class VideoHolder: ObservableObject {
    let player = LoopPlayer()
}

/// "Send back to Claude": a note on what should change.
struct SendBackSheet: View {
    let cut: ReelCut
    let api: API
    let done: (String) async -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var note = ""
    @State private var busy = false
    @State private var error: String?

    private var trimmed: String { note.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 12) {
                TextField("Say what should change", text: $note, axis: .vertical)
                    .lineLimit(5...10)
                    .padding(12)
                    .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
                Button { Task { await send() } } label: {
                    HStack {
                        if busy { ProgressView().tint(.white) }
                        Text("Send back").font(.headline)
                    }
                    .frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.borderedProminent)
                .tint(.orange)
                .disabled(busy || trimmed.isEmpty)
                if let error { Text(error).font(.footnote).foregroundStyle(.red) }
                Spacer()
            }
            .padding(20)
            .navigationTitle("Send back to Claude")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) } }
        }
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled(busy)
    }

    private func send() async {
        busy = true
        error = nil
        do {
            // The server takes at most 2000 characters.
            try await api.requestChanges(ref: cut.ref, note: String(trimmed.prefix(2000)))
            dismiss()
            await done("Sent back with your note")
        } catch {
            self.error = error.localizedDescription
            busy = false
        }
    }
}
