import SwiftUI

/// Opening the send-back sheet: where the video was.
struct SendBackStart: Identifiable {
    let id = UUID()
    let seconds: Double

    /// Stops the screen's video, which the sheet's own takes over from.
    @MainActor init(pausing video: LoopPlayer) {
        video.pause()
        seconds = video.time
    }
}

/// "Send back to Claude": a note on what should change and, where the cut has its clip list, notes on single clips.
struct SendBackSheet: View {
    let cut: ReelCut
    let api: API
    let startAt: Double
    let done: (String) async -> Void
    @Environment(\.dismiss) private var dismiss
    @StateObject private var player = LoopPlayer()
    @State private var note = ""
    @State private var pinned: [PinnedNote] = []
    @State private var clips: [CutClip] = []
    @State private var clipsError: String?
    @State private var busy = false
    @State private var error: String?
    @FocusState private var writing: UUID?

    private var trimmed: String { note.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var unwritten: Bool { pinned.contains { $0.trimmed.isEmpty } }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if cut.takesClipNotes { onClips }
                    TextField(placeholder, text: $note, axis: .vertical)
                        .lineLimit(cut.takesClipNotes ? 3...8 : 5...10)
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
                    .disabled(busy || unwritten || (trimmed.isEmpty && pinned.isEmpty))
                    if unwritten { Text("Write each clip note or remove it.").font(.footnote).foregroundStyle(.secondary) }
                    if let error { Text(error).font(.footnote).foregroundStyle(.red) }
                }
                .padding(20)
            }
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle("Send back to Claude")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) } }
        }
        .presentationDetents(cut.takesClipNotes ? [.large] : [.medium, .large])
        .interactiveDismissDisabled(busy || !pinned.isEmpty)
        .task { await loadClips() }
    }

    private var placeholder: String {
        guard cut.takesClipNotes else { return "Say what should change" }
        return cut.inFirstReview ? "Overall: music, pacing, anything about the whole cut" : "Music, pacing, anything about the whole video"
    }

    @ViewBuilder private var onClips: some View {
        LoopVideo(cut: cut, api: api, maxHeight: 300, player: player)
            .onChange(of: player.ready) { if player.ready { player.seek(min(startAt, player.duration)) } }
        if let clipsError {
            Text("Notes on single clips are not available for this cut (\(clipsError)). Use the overall note.")
                .font(.footnote)
                .foregroundStyle(.secondary)
        } else if cut.inFirstReview && cut.rendering != nil {
            Text("Notes on single clips wait until the new video is ready.").font(.footnote).foregroundStyle(.secondary)
        } else {
            Button(action: pin) {
                Label(clips.isEmpty ? "Loading the clips…" : "Add a note at this moment", systemImage: "plus")
                    .frame(maxWidth: .infinity, minHeight: 32)
            }
            .buttonStyle(.bordered)
            .tint(.orange)
            .disabled(busy || clips.isEmpty || !player.ready || pinned.count >= PinnedNote.most)
        }
        ForEach($pinned) { $item in
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Button(item.label) {
                        player.pause()
                        player.seek(item.from + 0.01)
                    }
                    .font(.subheadline.weight(.medium).monospacedDigit())
                    .tint(.primary)
                    Spacer()
                    Button { pinned.removeAll { $0.id == item.id } } label: { Image(systemName: "xmark").frame(width: 32, height: 32) }
                        .tint(.secondary)
                        .disabled(busy)
                        .accessibilityLabel("Remove the note on clip \(item.clip)")
                }
                TextField("What should change here", text: Binding(get: { item.text }, set: { item.text = limited($0) }), axis: .vertical)
                    .lineLimit(1...4)
                    .focused($writing, equals: item.id)
                    .padding(12)
                    .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
            }
        }
    }

    /// The server counts length the way JavaScript does.
    private func limited(_ text: String) -> String {
        var out = text
        while out.utf16.count > PinnedNote.longest { out.removeLast() }
        return out
    }

    private func pin() {
        player.pause()
        let now = player.player.currentTime().seconds
        guard let added = PinnedNote(at: now.isFinite ? now : player.time, in: clips) else { return }
        pinned.append(added)
        writing = added.id
    }

    private func loadClips() async {
        guard cut.takesClipNotes else { return }
        do {
            clips = try await api.cutClips(ref: cut.ref)
        } catch {
            if !Task.isCancelled { clipsError = error.localizedDescription }
        }
    }

    private func send() async {
        busy = true
        error = nil
        do {
            // The server takes at most 2000 characters.
            try await api.requestChanges(ref: cut.ref, note: String(trimmed.prefix(2000)), clipNotes: pinned)
            dismiss()
            await done(pinned.isEmpty ? "Sent back with your note" : "Sent back with your notes")
        } catch {
            self.error = error.localizedDescription
            busy = false
        }
    }
}
