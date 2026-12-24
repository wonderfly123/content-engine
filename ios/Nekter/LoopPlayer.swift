import AVFoundation
import SwiftUI

/// A video that is not a cut, such as one in the library: what tells it apart, and where its link comes from.
struct VideoFile {
    let id: String
    let link: @Sendable () async throws -> URL
    /// No picture will ever come, so none is waited for.
    var soundOnly = false
}

/// A cut's video (or a library one), looped, with sound, tap to pause and a scrubber.
struct LoopVideo: View {
    var cut: ReelCut?
    let api: API
    let maxHeight: CGFloat
    /// The screen's player, which the voice-over recorder uses too.
    @ObservedObject var player: LoopPlayer
    /// Off where the screen draws its own way through the video.
    var scrubber = true
    /// Played in place of a cut's video.
    var file: VideoFile?
    @Environment(\.scenePhase) private var scenePhase
    @State private var attempt = 0
    /// The first picture is on screen: until then the spinner stays over the black.
    @State private var showing = false
    /// The first picture has taken too long to come.
    @State private var slow = false

    private var pictured: Bool { showing || file?.soundOnly == true }
    private var waiting: Bool { player.error == nil && (!player.ready || !pictured) }
    private var problem: String? {
        player.error ?? (slow && waiting ? "The video is taking too long to open. Check your connection, then try again." : nil)
    }

    var body: some View {
        VStack(spacing: 8) {
            ZStack {
                Color.black
                PlayerSurface(player: player.player) { showing = $0 }
                if let problem {
                    VStack(spacing: 8) {
                        Text(problem).font(.footnote).foregroundStyle(.white).multilineTextAlignment(.center)
                        Button("Try again") { slow = false; attempt += 1 }.buttonStyle(.borderedProminent)
                    }
                    .padding()
                } else if !player.ready || !pictured {
                    ProgressView().tint(.white)
                } else if !player.playing {
                    Image(systemName: "play.fill").font(.largeTitle).foregroundStyle(.white.opacity(0.85))
                }
            }
            .aspectRatio(player.aspect, contentMode: .fit)
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .contentShape(Rectangle())
            .onTapGesture { if problem == nil { player.toggle() } }
            // A problem is read out, with its own button.
            .accessibilityElement(children: problem == nil ? .ignore : .contain)
            .accessibilityAddTraits(problem == nil ? .isButton : [])
            .accessibilityLabel(problem != nil ? "Video" : player.playing ? "Pause" : "Play")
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
        .task(id: player.source(of: cut, file: file, attempt: attempt)) { await player.load(cut: cut, file: file, api: api, attempt: attempt) }
        // Never a spinner without end.
        .task(id: "\(waiting)-\(attempt)") {
            slow = false
            guard waiting else { return }
            try? await Task.sleep(for: .seconds(30))
            if !Task.isCancelled { slow = true }
        }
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
    /// An edit of the clips, played from their footage in place of the cut's own video. Nil for the video.
    @Published var clips: [CutClip]?
    /// Off where the video should wait for a tap.
    var autoplay = true
    /// Where the next edit of the clips starts once it can play. Until then the clock of the old one is not read.
    private var landAt: Double?
    /// Goes up when the links to the footage have run out, which loads it again.
    @Published private var renewed = 0
    private var builtAt = Date.distantPast
    private var loaded: Source?

    /// What is played. A change of it loads again.
    struct Source: Hashable {
        let ref: String
        let file: String
        let version: Int
        let attempt: Int
        let clips: [CutClip]?
        let renewed: Int
    }

    func source(of cut: ReelCut?, file: VideoFile? = nil, attempt: Int) -> Source {
        Source(ref: cut?.ref ?? "library-\(file?.id ?? "")", file: cut?.videoFile ?? "", version: cut?.version ?? 1, attempt: attempt, clips: clips, renewed: renewed)
    }

    /// Plays another edit of the clips, from `at` seconds into it.
    func show(_ edit: [CutClip], at: Double) {
        // The same clips as now do not load again, so this only moves.
        if edit == clips && landAt == nil && ready { return seek(at) }
        clips = edit
        landAt = at
        time = at
    }

    private var clock: Any?
    private var ended: NSObjectProtocol?
    private var failed: NSObjectProtocol?
    private var watch: NSKeyValueObservation?
    private var wasPlaying = false
    private var seeking = false
    /// Seeks that have not landed: until they do the player's clock still says the old place.
    private var landing = 0

    func load(cut: ReelCut?, file: VideoFile? = nil, api: API, attempt: Int) async {
        let source = source(of: cut, file: file, attempt: attempt)
        // Coming back to the same video: just play on.
        if source == loaded && ready {
            if let at = landAt {
                landAt = nil
                seek(at)
            }
            if autoplay { play() }
            return
        }
        // From one edit of the clips to the next the old picture stays until the new one can play.
        let swapping = ready && clips != nil && loaded?.clips != nil
        if !swapping { ready = false }
        error = nil
        do {
            let item: AVPlayerItem
            let shape: CGFloat?
            if let clips, let cut {
                // Several quick changes make one new picture.
                if swapping { try await Task.sleep(for: .milliseconds(200)) }
                item = try await ClipPlayback.item(clips, cut: cut, api: api)
                shape = 9.0 / 16.0
            } else {
                let url: URL
                if let file {
                    url = try await file.link()
                } else if let cut {
                    url = try await api.reelMediaURL(ref: cut.ref, file: cut.videoFile, version: "\(cut.version ?? 1)")
                } else {
                    return
                }
                item = AVPlayerItem(url: url)
                shape = await Self.aspect(of: item.asset)
            }
            let length = try await item.asset.load(.duration).seconds
            try Task.checkCancellation()
            // Sound even with the ringer switch off, as a video app does.
            try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
            player.replaceCurrentItem(with: item)
            observe(item)
            if let shape { aspect = shape }
            duration = length.isFinite ? length : 0
            let start = min(landAt ?? (swapping ? time : keep.first?.from ?? 0), duration)
            landAt = nil
            time = start
            if start > 0 { seek(start) }
            loaded = source
            builtAt = .now
            ready = true
            if swapping ? playing : autoplay { play() } else { pause() }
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
                self.play()
            }
        }
        // A video can fail after it opened, with nothing on screen or halfway through.
        if let failed { NotificationCenter.default.removeObserver(failed) }
        failed = NotificationCenter.default.addObserver(forName: AVPlayerItem.failedToPlayToEndTimeNotification, object: item, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.fail() }
        }
        watch = item.observe(\.status) { [weak self] item, _ in
            guard item.status == .failed else { return }
            Task { @MainActor in if self?.player.currentItem === item { self?.fail() } }
        }
        if clock == nil {
            clock = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.1, preferredTimescale: 600), queue: .main) { [weak self] now in
                MainActor.assumeIsolated {
                    guard let self, !self.seeking, self.landing == 0, self.landAt == nil else { return }
                    self.time = now.seconds
                    self.skipTrimmed(now.seconds)
                }
            }
        }
    }

    deinit {
        if let clock { player.removeTimeObserver(clock) }
        if let ended { NotificationCenter.default.removeObserver(ended) }
        if let failed { NotificationCenter.default.removeObserver(failed) }
    }

    /// Says so on screen, with a way to try again from the same place.
    private func fail() {
        pause()
        ready = false
        if clips != nil {
            if landAt == nil { landAt = time }
            ClipFootage.shared.forget()
        }
        error = clips == nil ? "The video could not be played." : "The preview could not be played. Your changes are still here."
    }

    func play() {
        guard player.currentItem != nil else { return }
        playing = true
        if !held, loaded?.clips != nil, clips != nil, Date.now.timeIntervalSince(builtAt) > ClipFootage.fresh {
            landAt = time
            renewed += 1
            return
        }
        player.play()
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
        // A new edit still on its way starts where the person went meanwhile.
        if landAt != nil { landAt = to }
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
