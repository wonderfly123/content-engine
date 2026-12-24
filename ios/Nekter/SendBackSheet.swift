import SwiftUI

/// Opening the send-back sheet: where the video was.
struct SendBackStart: Identifiable {
    let id = UUID()
    let seconds: Double

    /// Stops the screen's video, which the sheet's own takes over from.
    @MainActor init(pausing video: LoopPlayer) {
        video.pause()
        // An edit of the clips runs on another clock than the video the sheet shows.
        seconds = video.clips == nil ? video.time : 0
    }
}

/// "Send back to Claude": notes on single clips, where the cut has its clip list, and a note on the whole cut.
struct SendBackSheet: View {
    let cut: ReelCut
    let api: API
    let startAt: Double
    let done: (String) async -> Void
    @Environment(\.dismiss) private var dismiss
    @StateObject private var player = LoopPlayer()
    @State private var note = ""
    /// In the order of their clips.
    @State private var pinned: [PinnedNote] = []
    @State private var spans: [ClipSpan] = []
    @State private var clipsError: String?
    @State private var busy = false
    @State private var error: String?
    /// The field being typed in: a clip note's, or the whole cut's.
    @FocusState private var writing: UUID?
    @State private var wholeField = UUID()
    /// The sheet's height, which the keyboard does not change.
    @State private var sheetHeight: CGFloat = 700

    private var trimmed: String { note.trimmed }
    private var written: [PinnedNote] { pinned.filter { !$0.trimmed.isEmpty } }
    /// A first-review cut being remade has a video its clip list may not match yet.
    private var waiting: Bool { cut.inFirstReview && cut.rendering != nil }
    private var strip: Bool { cut.takesClipNotes && !waiting && !spans.isEmpty }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if cut.takesClipNotes {
                    // Stays put: only the notes scroll under it.
                    top
                        .padding(.horizontal, 20)
                        .padding(.vertical, 8)
                        .layoutPriority(1)
                    Divider()
                }
                ScrollViewReader { scroller in
                    ScrollView {
                        VStack(alignment: .leading, spacing: 20) {
                            if cut.takesClipNotes { clipNotes }
                            whole
                        }
                        .padding(20)
                    }
                    .scrollDismissesKeyboard(.interactively)
                    .safeAreaInset(edge: .bottom, spacing: 0) { bottom }
                    .onChange(of: writing) { show(writing, scroller) }
                }
            }
            .background {
                Color.clear
                    .ignoresSafeArea()
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { sheetHeight = $0 }
            }
            .navigationTitle("Send back to Claude")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) } }
        }
        .presentationDetents(cut.takesClipNotes ? [.large] : [.medium, .large])
        .interactiveDismissDisabled(busy || !pinned.isEmpty)
        .task { await loadClips() }
    }

    private var top: some View {
        VStack(spacing: 8) {
            // Smaller while typing, so the field keeps its room above the keyboard.
            LoopVideo(cut: cut, api: api, maxHeight: sheetHeight * (writing == nil ? 0.3 : 0.14), player: player, scrubber: !strip)
                .onChange(of: player.ready) { if player.ready { player.seek(min(startAt, player.duration)) } }
            if strip {
                ClipStrip(spans: spans, noted: Set(pinned.map(\.clip)), player: player)
                here
            }
        }
    }

    @ViewBuilder private var clipNotes: some View {
        if let clipsError {
            Text("Notes on single clips are not available for this cut (\(clipsError)). Use the note on the whole cut.")
                .font(.footnote)
                .foregroundStyle(.secondary)
        } else if waiting {
            Text("Notes on single clips wait until the new video is ready.").font(.footnote).foregroundStyle(.secondary)
        } else if spans.isEmpty {
            Text("Loading the clips…").font(.footnote).foregroundStyle(.secondary)
        }
        if !pinned.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                Text("Notes on clips").font(.headline)
                ForEach($pinned) { $item in
                    ClipNoteCard(
                        cut: cut, api: api, note: $item, focus: $writing, disabled: busy,
                        jump: {
                            writing = nil
                            player.pause()
                            player.seek(item.from + 0.01)
                        },
                        remove: { pinned.removeAll { $0.id == item.id } }
                    )
                    .id(item.id)
                }
            }
        }
    }

    /// Where the video is, and the button for that clip.
    @ViewBuilder private var here: some View {
        if let span = spans.clip(at: player.time) {
            let has = pinned.contains { $0.clip == span.clip }
            HStack(spacing: 8) {
                Text("Clip \(span.clip) of \(spans.count) · \(clockTime(span.from)) to \(clockTime(span.to))")
                    .font(.subheadline.monospacedDigit())
                    .lineLimit(2)
                Spacer(minLength: 0)
                Button(has ? "Edit note" : "Add a note on this clip") { write(on: span) }
                    .font(.subheadline.weight(.medium))
                    .buttonStyle(.bordered)
                    .tint(.orange)
                    .disabled(busy || !player.ready || (!has && pinned.count >= PinnedNote.most))
            }
        }
    }

    private var whole: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Note on the whole cut").font(.headline)
            Text("Music, pacing, anything that is not about one clip.").font(.footnote).foregroundStyle(.secondary)
            TextField(strip ? "Optional" : "Say what should change", text: $note, axis: .vertical)
                .lineLimit(cut.takesClipNotes ? 3...8 : 5...10)
                .focused($writing, equals: wholeField)
                .padding(12)
                .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
        }
        .id(wholeField)
    }

    /// "2 clip notes and a note on the whole cut".
    private var count: String? {
        let clips = written.count
        guard clips > 0 else { return nil }
        return "\(clips) clip note\(clips == 1 ? "" : "s")\(trimmed.isEmpty ? "" : " and a note on the whole cut")"
    }

    private var bottom: some View {
        VStack(spacing: 8) {
            if let error { Text(error).font(.footnote).foregroundStyle(.red) }
            if let count { Text(count).font(.footnote).foregroundStyle(.secondary) }
            Button { Task { await send() } } label: {
                HStack {
                    if busy { ProgressView().tint(.white) }
                    Text("Send back").font(.headline)
                }
                .frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(.borderedProminent)
            .tint(.orange)
            .disabled(busy || (trimmed.isEmpty && written.isEmpty))
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 10)
        .background(.bar)
    }

    private func write(on span: ClipSpan) {
        player.pause()
        // Stays on the clip that was asked about, should the video have just run on.
        let now = player.player.currentTime().seconds
        if !(now >= span.from && now < span.to) { player.seek(span.start) }
        if let there = pinned.first(where: { $0.clip == span.clip }) {
            writing = there.id
            return
        }
        let added = PinnedNote(on: span)
        pinned.insert(added, at: pinned.firstIndex { $0.clip > added.clip } ?? pinned.endIndex)
        // The card has to be on screen before its field can take the focus.
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(100))
            writing = added.id
        }
    }

    /// Brings the field being typed in above the keyboard, once the keyboard is up.
    private func show(_ field: UUID?, _ scroller: ScrollViewProxy) {
        guard let field else { return }
        player.pause()
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(350))
            if writing == field { withAnimation { scroller.scrollTo(field, anchor: .center) } }
        }
    }

    private func loadClips() async {
        guard cut.takesClipNotes else { return }
        do {
            spans = try await api.cutClips(ref: cut.ref).spans
        } catch {
            if !Task.isCancelled { clipsError = error.localizedDescription }
        }
    }

    private func send() async {
        writing = nil
        busy = true
        error = nil
        do {
            // The server takes at most 2000 characters. A clip note with nothing written is left out.
            let notes = written
            try await api.requestChanges(ref: cut.ref, note: String(trimmed.prefix(2000)), clipNotes: notes)
            dismiss()
            await done(notes.isEmpty ? "Sent back with your note" : "Sent back with your notes")
        } catch {
            self.error = error.localizedDescription
            busy = false
        }
    }
}
