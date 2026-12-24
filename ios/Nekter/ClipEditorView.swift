import SwiftUI

/// Review and edit's "Edit clips" row, for a cut with its clip list: how long the cut is now, and the way into the editor.
struct ClipsRow: View {
    let cut: ReelCut
    let api: API
    /// The edit saved on this phone. Nil for none.
    @Binding var edit: [CutClip]?
    let video: LoopPlayer
    /// A voice-over take exists: it is timed to the current edit.
    let locked: Bool
    let disabled: Bool

    @State private var editing = false
    @State private var saved = false

    private var line: String {
        let before = cut.seconds.map { clockTime($0) }
        if let edit { return "New length \(clockTime(edit.shown))" + (before.map { " of \($0)" } ?? "") }
        return before.map { "\($0), unedited" } ?? "Unedited"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                video.pause()
                editing = true
            } label: {
                HStack {
                    Label("Edit clips", systemImage: "scissors").font(.headline)
                    Spacer()
                    Text(line).font(.subheadline.monospacedDigit()).foregroundStyle(.secondary)
                    Image(systemName: "chevron.right").font(.footnote).foregroundStyle(.secondary)
                }
                .padding(12)
                .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
            }
            .buttonStyle(.plain)
            .disabled(locked || disabled)
            .opacity(locked ? 0.5 : 1)
            if locked {
                Text("Your voice-over is timed to this edit. Redo the take to change it.").font(.footnote).foregroundStyle(.secondary)
            } else if edit != nil {
                Text("The video above plays your edit. It is kept on this phone and goes with Accept.").font(.footnote).foregroundStyle(.secondary)
            }
        }
        // The new edit plays here only once the editor is gone: closing it lets go of the phone's sound.
        .fullScreenCover(isPresented: $editing, onDismiss: {
            if saved { edit = ClipEditStore.clips(cut) }
            saved = false
        }) {
            ClipEditorView(cut: cut, api: api, saved: edit) { new in
                ClipEditStore.save(new, for: cut)
                saved = true
            }
        }
    }
}

/// The cut clip by clip. The video stays on top; the clip it is paused on is the one the controls change.
struct ClipEditorView: View {
    let cut: ReelCut
    let api: API
    let saved: [CutClip]?
    /// The new clips, or nil when they are the cut's own again.
    let done: ([CutClip]?) -> Void

    @Environment(\.dismiss) private var dismiss
    @StateObject private var player = LoopPlayer()
    /// The clips of the video as it is on the server.
    @State private var original: [CutClip] = []
    @State private var history: ClipHistory?
    @State private var status = "Loading the clips…"
    @State private var failed = false
    @State private var attempt = 0
    @State private var ordering = false
    @State private var leaving = false

    /// One tap on Shorter or Longer, in seconds on screen.
    private static let step = 0.1

    private var items: [EditedClip] { history?.clips ?? [] }
    private var clips: [CutClip] { items.map(\.clip) }
    private var changed: Bool { !clips.sameShots(as: original) }
    /// Changed since the editor was opened.
    private var unsaved: Bool { history != nil && !clips.sameShots(as: saved ?? original) }
    private var tooLong: Bool { clips.reduce(0) { $0 + $1.length } > CutClip.longestCut }

    var body: some View {
        NavigationStack {
            Group {
                if history == nil { opening } else { editor }
            }
            .navigationTitle("Edit clips")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { if unsaved { leaving = true } else { dismiss() } }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        done(changed ? clips : nil)
                        dismiss()
                    }
                    .disabled(history == nil || tooLong)
                }
            }
            .confirmationDialog("Leave without saving your clip changes?", isPresented: $leaving, titleVisibility: .visible) {
                Button("Discard changes", role: .destructive) { dismiss() }
                Button("Keep editing", role: .cancel) {}
            }
        }
        .tint(.orange)
        .task(id: attempt) { await load() }
        .onDisappear { player.pause() }
    }

    private var opening: some View {
        VStack(spacing: 12) {
            if !failed { ProgressView() }
            Text(status).font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
            if failed { Button("Try again") { attempt += 1 }.buttonStyle(.borderedProminent) }
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var editor: some View {
        GeometryReader { screen in
            let spans = clips.shownSpans
            VStack(spacing: 0) {
                VStack(spacing: 10) {
                    LoopVideo(cut: cut, api: api, maxHeight: screen.size.height * 0.42, player: player, scrubber: false)
                    ClipStrip(spans: spans, noted: [], player: player)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                Divider()
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        summary
                        if let here = spans.clip(at: player.time), items.indices.contains(here.clip - 1) {
                            card(here.clip - 1, here)
                        }
                    }
                    .padding(16)
                }
            }
        }
        .sheet(isPresented: $ordering) {
            ClipOrderSheet(cut: cut, api: api, clips: items) { next in
                let here = current.flatMap { items.indices.contains($0) ? items[$0].id : nil }
                apply(next, at: next.firstIndex { $0.id == here } ?? 0)
            }
        }
    }

    private var summary: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(changed ? "New length \(tenths(clips.shown)), was \(tenths(original.shown))" : "\(tenths(original.shown)), unedited")
                    .font(.subheadline.monospacedDigit())
                Spacer()
                stepButton("Undo", "arrow.uturn.backward", history?.canUndo == true) { history?.undo() }
                stepButton("Redo", "arrow.uturn.forward", history?.canRedo == true) { history?.redo() }
            }
            if tooLong { Text("The cut is longer than 3 minutes. Make it shorter to save it.").font(.footnote).foregroundStyle(.red) }
        }
    }

    private func stepButton(_ label: String, _ icon: String, _ on: Bool, _ step: @escaping () -> Void) -> some View {
        Button {
            step()
            player.pause()
            player.show(clips, at: min(player.time, max(clips.shown - 0.04, 0)))
        } label: {
            Image(systemName: icon).frame(minWidth: 32, minHeight: 32)
        }
        .buttonStyle(.bordered)
        .disabled(!on)
        .accessibilityLabel(label)
    }

    private func card(_ index: Int, _ span: ClipSpan) -> some View {
        let clip = items[index].clip
        let id = items[index].id
        return VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                FootageThumb(cut: cut, api: api, clip: clip)
                    .frame(width: 45, height: 80)
                    .clipShape(RoundedRectangle(cornerRadius: 8))
                VStack(alignment: .leading, spacing: 2) {
                    Text("Clip \(index + 1) of \(items.count)").font(.headline)
                    if let label = clip.label { Text(label).font(.footnote).foregroundStyle(.secondary).lineLimit(2) }
                    Text("\(tenths(clip.shown)) on screen\(clip.speed == 1 ? "" : ", at \(String(format: "%g", clip.speed))x speed")")
                        .font(.footnote.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
            }
            if player.playing {
                Text("Pause the video on a clip to change it, or tap the clip in the strip.").font(.footnote).foregroundStyle(.secondary)
            }
            VStack(alignment: .leading, spacing: 12) {
                ClipTrimBar(
                    clip: clip,
                    moveStart: { new in change(id, showEnd: false) { _ in new } },
                    moveEnd: { new in change(id, showEnd: true) { _ in new } }
                )
                // A new bar for another clip, so a drag never carries over.
                .id(id)
                nudges("Start", "the start of clip \(index + 1)", of: clip, shorter: { $0.movingStart(by: Self.step) }, longer: { $0.movingStart(by: -Self.step) }) { change(id, showEnd: false, $0) }
                nudges("End", "the end of clip \(index + 1)", of: clip, shorter: { $0.movingEnd(by: -Self.step) }, longer: { $0.movingEnd(by: Self.step) }) { change(id, showEnd: true, $0) }
                Text("Drag an orange handle, or tap to change 0.1s at a time.").font(.footnote).foregroundStyle(.secondary)
                actions(index, span)
            }
            // Not while the preview is being put together: a change counts straight away and the picture follows.
            .disabled(player.playing)
            .opacity(player.playing ? 0.4 : 1)
        }
        .padding(12)
        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 12))
    }

    private func nudges(_ label: String, _ what: String, of clip: CutClip, shorter: @escaping (CutClip) -> CutClip, longer: @escaping (CutClip) -> CutClip, _ change: @escaping ((CutClip) -> CutClip) -> Void) -> some View {
        HStack(spacing: 8) {
            Text(label).font(.subheadline.weight(.medium)).frame(width: 48, alignment: .leading)
            button("Shorter", "minus") { change(shorter) }
                .disabled(shorter(clip).sameShot(as: clip))
                .accessibilityLabel("Cut 0.1 seconds from \(what)")
            button("Longer", "plus") { change(longer) }
                .disabled(longer(clip).sameShot(as: clip))
                .accessibilityLabel("Add 0.1 seconds to \(what)")
        }
    }

    private func actions(_ index: Int, _ span: ClipSpan) -> some View {
        let clip = items[index].clip
        let pieces = clip.split(at: player.time - span.from)
        let room = items.count < CutClip.mostClips
        return VStack(spacing: 8) {
            HStack(spacing: 8) {
                button("Split here", "square.split.2x1") {
                    guard let pieces else { return }
                    var next = items
                    next[index].clip = pieces.0
                    next.insert(EditedClip(clip: pieces.1), at: index + 1)
                    apply(next, at: index + 1)
                }
                .disabled(pieces == nil || !room)
                .accessibilityHint("Makes two clips where the video is paused")
                button("Duplicate", "plus.square.on.square") {
                    var next = items
                    next.insert(EditedClip(clip: clip), at: index + 1)
                    apply(next, at: index + 1)
                }
                .disabled(!room)
                .accessibilityHint("Puts a copy right after this clip")
            }
            HStack(spacing: 8) {
                button("Change order", "arrow.up.arrow.down") { ordering = true }
                    .disabled(items.count < 2)
                button("Remove clip", "trash", role: .destructive) {
                    var next = items
                    next.remove(at: index)
                    apply(next, at: min(index, next.count - 1))
                }
                .disabled(items.count < 2)
            }
            if changed {
                button("Undo all changes", "arrow.counterclockwise") { apply(original.map { EditedClip(clip: $0) }, at: 0) }
            }
        }
    }

    private func button(_ label: String, _ icon: String, role: ButtonRole? = nil, action: @escaping () -> Void) -> some View {
        Button(role: role, action: action) {
            Label(label, systemImage: icon).font(.subheadline).lineLimit(1).minimumScaleFactor(0.8).frame(maxWidth: .infinity, minHeight: 32)
        }
        .buttonStyle(.bordered)
    }

    private func tenths(_ seconds: Double) -> String { String(format: "%.1fs", seconds) }

    /// The clip the video is on.
    private var current: Int? { clips.shownSpans.clip(at: player.time).map { $0.clip - 1 } }

    /// Changes a clip as it is now, with the video on the end that moved. Quick taps each count: the change is worked out
    /// from the last one, not from what the screen last drew.
    private func change(_ id: UUID, showEnd: Bool, _ edit: (CutClip) -> CutClip) {
        guard let index = items.firstIndex(where: { $0.id == id }) else { return }
        var next = items
        next[index].clip = edit(next[index].clip)
        apply(next, at: index, showEnd: showEnd)
    }

    private func apply(_ next: [EditedClip], at index: Int, showEnd: Bool = false) {
        player.pause()
        guard next != items else { return }
        history?.change(to: next)
        let spans = clips.shownSpans
        guard spans.indices.contains(index) else { return }
        let span = spans[index]
        player.show(clips, at: showEnd ? max(span.to - 0.02, span.start) : span.start)
    }

    private func load() async {
        guard history == nil else { return }
        failed = false
        status = "Loading the clips…"
        do {
            var list = try await api.clipList(ref: cut.ref)
            while true {
                let used = Set(list.clips.map(\.file))
                let footage = (list.footage ?? []).filter { used.contains($0.id) }
                let ready = footage.filter(\.ready).count
                if ready == footage.count { break }
                status = list.problem ?? "Getting the clips ready (\(ready) of \(footage.count)). This can take a minute or two."
                try await Task.sleep(for: .seconds(5))
                list = try await api.clipList(ref: cut.ref)
            }
            guard !list.clips.isEmpty else { throw UploadError(message: "This cut has no clips.") }
            status = "Opening the clips…"
            // The library knows lengths in whole seconds; the footage itself says exactly where it ends.
            let lengths = try await ClipFootage.shared.lengths(of: Set((list.clips + (saved ?? [])).map(\.file)), cut: cut, api: api)
            func exact(_ clip: CutClip) -> CutClip {
                var clip = clip
                if let length = lengths[clip.file], length > 0 { clip.max = min(clip.reach, max(length, clip.in + clip.dur)) }
                return clip
            }
            original = list.clips.map(exact)
            let start = (saved ?? original).map(exact)
            player.autoplay = false
            player.show(start, at: 0)
            history = ClipHistory(start)
        } catch {
            guard !Task.isCancelled else { return }
            status = "The clips could not be opened. \(error.localizedDescription)"
            failed = true
        }
    }
}
