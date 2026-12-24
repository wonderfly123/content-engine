import SwiftUI

/// Review and edit's "Trim" row: how long the cut is now, and the way into the trim screen.
struct TrimRow: View {
    let cut: ReelCut
    let api: API
    @Binding var keep: [KeptRange]
    let video: LoopPlayer
    /// A voice-over take exists: it is timed to the current edit.
    let locked: Bool
    let disabled: Bool

    @State private var duration = 0.0
    @State private var editing = false

    private var line: String {
        guard duration > 0 else { return "Loading the video…" }
        if keep.isEmpty || !keep.isTrim(of: duration) { return "\(clockTime(duration)), unedited" }
        return "New length \(clockTime(keep.seconds)) of \(clockTime(duration))"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                video.pause()
                editing = true
            } label: {
                HStack {
                    Label("Trim", systemImage: "scissors").font(.headline)
                    Spacer()
                    Text(line).font(.subheadline.monospacedDigit()).foregroundStyle(.secondary)
                    Image(systemName: "chevron.right").font(.footnote).foregroundStyle(.secondary)
                }
                .padding(12)
                .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
            }
            .buttonStyle(.plain)
            .disabled(locked || disabled || duration <= 0)
            .opacity(locked ? 0.5 : 1)
            if locked {
                Text("Your voice-over is timed to this edit. Redo the take to change it.").font(.footnote).foregroundStyle(.secondary)
            }
        }
        .onReceive(video.$duration) { duration = $0 }
        .fullScreenCover(isPresented: $editing) {
            TrimEditorView(cut: cut, api: api, saved: keep) { new in
                keep = new
                TrimStore.save(new, for: cut)
            }
        }
    }
}

/// The video with its timeline: move the start and end, cut sections out, and hear it as it will be cut.
struct TrimEditorView: View {
    let cut: ReelCut
    let api: API
    let done: ([KeptRange]) -> Void

    @Environment(\.dismiss) private var dismiss
    @StateObject private var player = LoopPlayer()
    @State private var trim: TrimState
    /// The first half of "cut a section out": where the section starts.
    @State private var mark: Double?

    init(cut: ReelCut, api: API, saved: [KeptRange], done: @escaping ([KeptRange]) -> Void) {
        self.cut = cut
        self.api = api
        self.done = done
        _trim = State(initialValue: TrimState(keep: saved))
    }

    private var duration: Double { player.duration }
    private var keep: [KeptRange] { duration > 0 ? trim.kept(duration) : [] }
    private var edited: Bool { duration > 0 && keep.isTrim(of: duration) }

    var body: some View {
        NavigationStack {
            GeometryReader { screen in
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        LoopVideo(cut: cut, api: api, maxHeight: screen.size.height * 0.55, player: player, scrubber: false)
                        VStack(spacing: 6) {
                            timeline
                            TimeLine(player: player)
                        }
                        Text(line).font(.footnote).foregroundStyle(.secondary)
                        buttons
                        gaps
                    }
                    .padding(16)
                }
            }
            .navigationTitle("Trim")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        done(edited ? keep : [])
                        dismiss()
                    }
                    .disabled(!player.ready || keep.isEmpty)
                }
            }
        }
        .tint(.orange)
        .onChange(of: keep) { player.keep = keep }
        .onDisappear { player.pause() }
    }

    private var line: String {
        guard duration > 0 else { return "Loading the video…" }
        if keep.isEmpty { return "Nothing is left of the video. Reset and try again." }
        return edited
            ? "New length \(clockTime(keep.seconds)) of \(clockTime(duration)). It plays the way it will be cut."
            : "\(clockTime(duration)), unedited. Pause where you want a change, then use the buttons."
    }

    /// Kept parts in orange, the section being marked in red, and the playhead. Tap or drag to move.
    private var timeline: some View {
        GeometryReader { box in
            let width = box.size.width
            let length = max(duration, 0.1)
            ZStack(alignment: .leading) {
                Rectangle().fill(.quaternary)
                ForEach(keep, id: \.self) { part in
                    Rectangle().fill(.orange.opacity(0.45))
                        .frame(width: (part.to - part.from) / length * width)
                        .offset(x: part.from / length * width)
                }
                if let mark {
                    Rectangle().fill(.red.opacity(0.5))
                        .frame(width: abs(player.time - mark) / length * width)
                        .offset(x: min(mark, player.time) / length * width)
                }
                Rectangle().fill(.primary)
                    .frame(width: 3)
                    .offset(x: min(max(player.time / length, 0), 1) * width - 1.5)
            }
            .clipShape(RoundedRectangle(cornerRadius: 8))
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { drag in
                        player.pause()
                        player.seek(min(max(drag.location.x / max(width, 1), 0), 1) * duration)
                    }
            )
        }
        .frame(height: 44)
        .disabled(!player.ready)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Position in the video")
        .accessibilityValue(clockTime(player.time.rounded(.down)))
        .accessibilityAdjustableAction { direction in
            player.pause()
            player.seek(min(max(player.time + (direction == .increment ? 1 : -1), 0), duration))
        }
    }

    private var buttons: some View {
        VStack(spacing: 8) {
            HStack(spacing: 8) {
                button("Start here") { trim.start = player.time }
                button("End here") { trim.end = player.time }
            }
            if let mark {
                HStack(spacing: 8) {
                    button("Cut \(tenths(min(mark, player.time))) to \(tenths(max(mark, player.time)))", role: .destructive) {
                        if abs(player.time - mark) >= TrimState.shortest {
                            trim.removed.append(KeptRange(from: min(mark, player.time), to: max(mark, player.time)))
                        }
                        self.mark = nil
                    }
                    button("Cancel") { self.mark = nil }
                }
            } else {
                button("Cut a section from here") { mark = player.time }
                if edited { button("Reset") { trim = TrimState() } }
            }
        }
        .disabled(!player.ready)
    }

    /// Sections cut out of the middle, each with a way to put it back.
    @ViewBuilder private var gaps: some View {
        let cutOut = zip(keep, keep.dropFirst()).map { KeptRange(from: $0.to, to: $1.from) }
        ForEach(cutOut, id: \.self) { gap in
            Button {
                trim.removed.removeAll { !(max($0.from, $0.to) <= gap.from || min($0.from, $0.to) >= gap.to) }
            } label: {
                Label("Cut \(tenths(gap.from)) to \(tenths(gap.to))", systemImage: "xmark")
                    .font(.footnote)
            }
            .buttonStyle(.bordered)
            .tint(.secondary)
            .accessibilityLabel("Put back \(tenths(gap.from)) to \(tenths(gap.to))")
        }
    }

    private func button(_ label: String, role: ButtonRole? = nil, action: @escaping () -> Void) -> some View {
        Button(role: role, action: action) { Text(label).frame(maxWidth: .infinity, minHeight: 32) }
            .buttonStyle(.bordered)
    }

    private func tenths(_ seconds: Double) -> String { String(format: "%.1fs", seconds) }
}
