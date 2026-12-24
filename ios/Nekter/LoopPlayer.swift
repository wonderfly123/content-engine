import AVFoundation
import SwiftUI

/// A cut's video, looped, with sound, tap to pause and a scrubber.
struct LoopVideo: View {
    let cut: ReelCut
    let api: API
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var player = LoopPlayer()
    @State private var attempt = 0

    var body: some View {
        VStack(spacing: 8) {
            ZStack {
                Color.black
                PlayerSurface(player: player.player)
                if let error = player.error {
                    VStack(spacing: 8) {
                        Text(error).font(.footnote).foregroundStyle(.white)
                        Button("Try again") { attempt += 1 }.buttonStyle(.borderedProminent)
                    }
                    .padding()
                } else if !player.ready {
                    ProgressView().tint(.white)
                } else if !player.playing {
                    Image(systemName: "play.fill").font(.largeTitle).foregroundStyle(.white.opacity(0.85))
                }
            }
            .aspectRatio(9.0 / 16.0, contentMode: .fit)
            .frame(maxHeight: 460)
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .contentShape(Rectangle())
            .onTapGesture { player.toggle() }
            .accessibilityAddTraits(.isButton)
            .accessibilityLabel(player.playing ? "Pause" : "Play")

            Slider(value: Binding(get: { player.time }, set: { player.seek($0) }), in: 0...max(player.duration, 0.1)) { player.scrubbing($0) }
                .disabled(!player.ready)
                .accessibilityLabel("Position in the video")
        }
        .task(id: "\(cut.videoFile)-\(cut.version ?? 1)-\(attempt)") { await player.load(cut: cut, api: api, attempt: attempt) }
        .onDisappear { player.leave() }
        .onChange(of: scenePhase) { if scenePhase != .active { player.pause() } }
    }
}

@MainActor
final class LoopPlayer: ObservableObject {
    let player = AVPlayer()
    @Published private(set) var time = 0.0
    @Published private(set) var duration = 0.0
    @Published private(set) var playing = false
    @Published private(set) var ready = false
    @Published private(set) var error: String?

    private var loaded = ""
    private var clock: Any?
    private var ended: NSObjectProtocol?
    private var wasPlaying = false
    private var seeking = false

    func load(cut: ReelCut, api: API, attempt: Int) async {
        let key = "\(cut.ref)-\(cut.videoFile)-\(cut.version ?? 1)-\(attempt)"
        // Coming back to the same video: just play on.
        if key == loaded && ready { play(); return }
        ready = false
        error = nil
        do {
            let url = try await api.reelMediaURL(ref: cut.ref, file: cut.videoFile, version: "\(cut.version ?? 1)")
            let item = AVPlayerItem(url: url)
            let length = try await item.asset.load(.duration).seconds
            try Task.checkCancellation()
            // Sound even with the ringer switch off, as a video app does.
            try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
            player.replaceCurrentItem(with: item)
            observe(item)
            duration = length.isFinite ? length : 0
            time = 0
            loaded = key
            ready = true
            play()
        } catch {
            if !Task.isCancelled { self.error = error.localizedDescription }
        }
    }

    private func observe(_ item: AVPlayerItem) {
        if let ended { NotificationCenter.default.removeObserver(ended) }
        ended = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.player.seek(to: .zero)
                self?.player.play()
            }
        }
        if clock == nil {
            clock = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.1, preferredTimescale: 600), queue: .main) { [weak self] now in
                MainActor.assumeIsolated {
                    guard let self, !self.seeking else { return }
                    self.time = now.seconds
                }
            }
        }
    }

    deinit {
        if let clock { player.removeTimeObserver(clock) }
        if let ended { NotificationCenter.default.removeObserver(ended) }
    }

    func play() {
        guard player.currentItem != nil else { return }
        player.play()
        playing = true
    }

    func pause() {
        player.pause()
        playing = false
    }

    func toggle() { playing ? pause() : play() }

    /// The screen is going: stop, and let whatever was playing elsewhere carry on.
    func leave() {
        pause()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    func seek(_ to: Double) {
        time = to
        player.seek(to: CMTime(seconds: to, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
    }

    /// The finger went down on (or left) the scrubber.
    func scrubbing(_ on: Bool) {
        seeking = on
        if on {
            wasPlaying = playing
            pause()
        } else if wasPlaying {
            play()
        }
    }
}

private struct PlayerSurface: UIViewRepresentable {
    let player: AVPlayer

    final class Surface: UIView {
        override class var layerClass: AnyClass { AVPlayerLayer.self }
    }

    func makeUIView(context: Context) -> Surface {
        let view = Surface()
        let layer = view.layer as? AVPlayerLayer
        layer?.player = player
        layer?.videoGravity = .resizeAspect
        return view
    }

    func updateUIView(_ view: Surface, context: Context) {}
}
