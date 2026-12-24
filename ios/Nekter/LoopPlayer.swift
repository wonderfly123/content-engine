import AVFoundation
import SwiftUI

/// A cut's video, looped, with sound, tap to pause and a scrubber.
struct LoopVideo: View {
    let cut: ReelCut
    let api: API
    let maxHeight: CGFloat
    /// The screen's player, which the voice-over recorder uses too.
    @ObservedObject var player: LoopPlayer
    /// Off where the screen draws its own way through the video.
    var scrubber = true
    @Environment(\.scenePhase) private var scenePhase
    @State private var attempt = 0
    /// The first picture is on screen: until then the spinner stays over the black.
    @State private var showing = false

    var body: some View {
        VStack(spacing: 8) {
            ZStack {
                Color.black
                PlayerSurface(player: player.player) { showing = $0 }
                if let error = player.error {
                    VStack(spacing: 8) {
                        Text(error).font(.footnote).foregroundStyle(.white)
                        Button("Try again") { attempt += 1 }.buttonStyle(.borderedProminent)
                    }
                    .padding()
                } else if !player.ready || !showing {
                    ProgressView().tint(.white)
                } else if !player.playing {
                    Image(systemName: "play.fill").font(.largeTitle).foregroundStyle(.white.opacity(0.85))
                }
            }
            .aspectRatio(player.aspect, contentMode: .fit)
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .contentShape(Rectangle())
            .onTapGesture { player.toggle() }
            .accessibilityAddTraits(.isButton)
            .accessibilityLabel(player.playing ? "Pause" : "Play")
            // Full width, unless that would make it taller than maxHeight: then narrower and centered.
            .frame(maxWidth: maxHeight * player.aspect)
            .frame(maxWidth: .infinity)

            if scrubber {
                Slider(value: Binding(get: { player.time }, set: { player.seek($0) }), in: 0...max(player.duration, 0.1)) { player.scrubbing($0) }
                    .disabled(!player.ready)
                    .accessibilityLabel("Position in the video")
                TimeLine(player: player).padding(.top, -6)
            }
        }
        .task(id: "\(cut.videoFile)-\(cut.version ?? 1)-\(attempt)") { await player.load(cut: cut, api: api, attempt: attempt) }
        // The recorder covering this screen is not leaving it.
        .onDisappear { if !player.held { player.leave() } }
        .onChange(of: scenePhase) { if scenePhase != .active { player.pause() } }
    }
}

/// Where the video is and how long it is, as every player shows.
struct TimeLine: View {
    @ObservedObject var player: LoopPlayer

    var body: some View {
        HStack {
            Text(clockTime(player.time.rounded(.down)))
            Spacer()
            Text(clockTime(player.duration))
        }
        .font(.footnote.monospacedDigit())
        .foregroundStyle(.secondary)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(clockTime(player.time.rounded(.down))) of \(clockTime(player.duration))")
    }
}

@MainActor
final class LoopPlayer: ObservableObject {
    let player = AVPlayer()
    /// Width divided by height, 9:16 until the video says otherwise.
    @Published private(set) var aspect: CGFloat = 9.0 / 16.0
    @Published private(set) var time = 0.0
    @Published private(set) var duration = 0.0
    @Published private(set) var playing = false
    @Published private(set) var ready = false
    @Published private(set) var error: String?

    /// Held by the voice-over recorder: muted and played once through.
    private(set) var held = false
    /// The parts a trim keeps: playback jumps over the rest. Empty for all of it.
    var keep: [KeptRange] = []
    private var loaded = ""
    private var clock: Any?
    private var ended: NSObjectProtocol?
    private var wasPlaying = false
    private var seeking = false
    /// Seeks that have not landed: until they do the player's clock still says the old place.
    private var landing = 0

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
            let shape = await Self.aspect(of: item.asset)
            try Task.checkCancellation()
            // Sound even with the ringer switch off, as a video app does.
            try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
            player.replaceCurrentItem(with: item)
            observe(item)
            if let shape { aspect = shape }
            duration = length.isFinite ? length : 0
            time = keep.first?.from ?? 0
            if time > 0 { seek(time) }
            loaded = key
            ready = true
            play()
        } catch {
            if !Task.isCancelled { self.error = error.localizedDescription }
        }
    }

    /// The picture's shape as it is shown, after any rotation the file asks for.
    private static func aspect(of asset: AVAsset) async -> CGFloat? {
        guard let track = try? await asset.loadTracks(withMediaType: .video).first,
              let (natural, transform) = try? await track.load(.naturalSize, .preferredTransform)
        else { return nil }
        let shown = natural.applying(transform)
        guard shown.width != 0, shown.height != 0 else { return nil }
        return abs(shown.width / shown.height)
    }

    private func observe(_ item: AVPlayerItem) {
        if let ended { NotificationCenter.default.removeObserver(ended) }
        ended = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                if self.held { return self.pause() }
                self.seek(self.keep.first?.from ?? 0)
                self.player.play()
            }
        }
        if clock == nil {
            clock = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.1, preferredTimescale: 600), queue: .main) { [weak self] now in
                MainActor.assumeIsolated {
                    guard let self, !self.seeking, self.landing == 0 else { return }
                    self.time = now.seconds
                    self.skipTrimmed(now.seconds)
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
        landing += 1
        player.seek(to: CMTime(seconds: to, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in
            Task { @MainActor in self?.landing -= 1 }
        }
    }

    /// How long one play through is while held.
    var takeLength: Double { keep.isEmpty ? duration : keep.seconds }

    func hold(keep: [KeptRange]) {
        held = true
        self.keep = keep
        player.isMuted = true
        pause()
        seek(keep.first?.from ?? 0)
    }

    /// Back to the start, waiting until the picture is there.
    func restart() async {
        pause()
        time = keep.first?.from ?? 0
        await player.seek(to: CMTime(seconds: time, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
    }

    /// Back to an ordinary looping video with sound, paused.
    func release() {
        held = false
        player.isMuted = false
        pause()
        seek(keep.first?.from ?? 0)
    }

    /// Jumps over what a trim cuts out. At its end a held video stops and any other starts over.
    private func skipTrimmed(_ now: Double) {
        guard playing, !keep.isEmpty, !keep.contains(where: { now >= $0.from - 0.05 && now < $0.to }) else { return }
        let next = keep.first { $0.from > now }
        guard let to = next?.from ?? (held ? nil : keep[0].from) else { return pause() }
        seek(to)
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

struct PlayerSurface: UIViewRepresentable {
    let player: AVPlayer
    /// Told whether a picture is on screen yet.
    var shown: (@MainActor @Sendable (Bool) -> Void)?

    final class Surface: UIView {
        override class var layerClass: AnyClass { AVPlayerLayer.self }
        var watching: NSKeyValueObservation?
    }

    func makeUIView(context: Context) -> Surface {
        let view = Surface()
        let layer = view.layer as? AVPlayerLayer
        layer?.player = player
        layer?.videoGravity = .resizeAspect
        if let shown {
            view.watching = layer?.observe(\.isReadyForDisplay, options: [.initial, .new]) { layer, _ in
                let ready = layer.isReadyForDisplay
                Task { @MainActor in shown(ready) }
            }
        }
        return view
    }

    func updateUIView(_ view: Surface, context: Context) {}
}
