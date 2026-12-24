import AVFoundation
import SwiftUI

/// The video held still: drag (or step) to the frame to use as the cover.
struct CoverPicker: View {
    let cut: ReelCut
    let api: API
    let start: Double
    /// False for a scheduled cut, where the frame is only handed back: "Save changes" sends it.
    var saves = true
    let saved: (Double) -> Void

    @Environment(\.dismiss) private var dismiss
    @StateObject private var player = LoopPlayer()
    @State private var at = 0.0
    @State private var seeking = false
    @State private var attempt = 0
    @State private var busy = false
    @State private var error: String?

    /// The very end of a file has no picture, and the server allows half a second past the cut's length.
    private var last: Double {
        let length = cut.seconds.map { $0 > 0 ? min(player.duration, $0 + 0.5) : player.duration } ?? player.duration
        return max(length - 0.05, 0.1)
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 12) {
                ZStack {
                    Color.black
                    PlayerSurface(player: player.player)
                    if let failed = player.error {
                        VStack(spacing: 8) {
                            Text(failed).font(.footnote).foregroundStyle(.white)
                            Button("Try again") { attempt += 1 }.buttonStyle(.borderedProminent)
                        }
                        .padding()
                    } else if !player.ready {
                        ProgressView().tint(.white)
                    }
                }
                .aspectRatio(player.aspect, contentMode: .fit)
                .clipShape(RoundedRectangle(cornerRadius: 12))
                .frame(maxWidth: .infinity, maxHeight: .infinity)

                Slider(value: Binding(get: { at }, set: { move(to: $0) }), in: 0...last)
                    .tint(.orange)
                    .accessibilityLabel("Cover frame")
                HStack(spacing: 24) {
                    step("chevron.left", "One frame back", -1)
                    Text(clockTime(at, hundredths: true)).font(.subheadline.monospacedDigit())
                    step("chevron.right", "One frame on", 1)
                }
                Button { Task { await save() } } label: {
                    HStack {
                        if busy { ProgressView().tint(.white) }
                        Text("Use this frame").font(.headline)
                    }
                    .frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.borderedProminent)
                .tint(.orange)
                .disabled(busy || !player.ready)
                if let error { Text(error).font(.footnote).foregroundStyle(.red) }
            }
            .disabled(busy)
            .padding(20)
            .navigationTitle("Cover")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) } }
        }
        // A drag on the slider must not pull the sheet down.
        .interactiveDismissDisabled()
        .task(id: attempt) {
            player.player.isMuted = true
            await player.load(cut: cut, api: api, attempt: attempt)
            guard player.ready else { return }
            player.pause()
            await showFirstFrame()
        }
        .onDisappear { player.pause() }
    }

    private func step(_ icon: String, _ label: String, _ frames: Double) -> some View {
        Button { move(to: at + frames / 30) } label: { Image(systemName: icon).frame(width: 44, height: 44) }
            .tint(.orange)
            .disabled(!player.ready)
            .accessibilityLabel(label)
    }

    /// A seek made before the video is ready to play draws nothing, and the first one after can be
    /// missed too: waits, seeks, then steps a frame away and back.
    private func showFirstFrame() async {
        seeking = true
        defer { seeking = false }
        at = min(max(start, 0), last)
        for _ in 0..<200 where player.player.currentItem?.status != .readyToPlay {
            try? await Task.sleep(for: .milliseconds(50))
            if Task.isCancelled { return }
        }
        let target = at
        await seek(target)
        try? await Task.sleep(for: .milliseconds(150))
        await seek(target >= 1.0 / 30 ? target - 1.0 / 30 : target + 1.0 / 30)
        await seek(target)
        // Moved by hand in the meantime.
        seeking = false
        if at != target { move(to: at) }
    }

    private func seek(_ seconds: Double) async {
        await player.player.seek(to: CMTime(seconds: seconds, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
    }

    /// Exact seeks one at a time, so the picture keeps up with the finger.
    private func move(to seconds: Double) {
        at = min(max(seconds, 0), last)
        guard !seeking else { return }
        seeking = true
        Task {
            var shown = -1.0
            while shown != at {
                shown = at
                await seek(shown)
            }
            seeking = false
        }
    }

    private func save() async {
        let seconds = (at * 100).rounded() / 100
        guard saves else {
            saved(seconds)
            dismiss()
            return
        }
        busy = true
        error = nil
        do {
            try await api.saveCover(ref: cut.ref, at: seconds)
            saved(seconds)
            dismiss()
        } catch {
            self.error = error.localizedDescription
            busy = false
        }
    }
}
