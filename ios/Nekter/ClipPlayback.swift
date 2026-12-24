import AVFoundation
import UIKit

/// The footage clips are cut from: the server's small copies, opened once and shared by the player and the pictures.
@MainActor
final class ClipFootage {
    static let shared = ClipFootage()
    /// The server's links work for ten minutes. One is used for a new picture for half of that, so what was
    /// just put together has the other half to play.
    static let fresh: TimeInterval = 5 * 60

    private struct Opened {
        let task: Task<AVURLAsset, Error>
        let at: Date
    }
    private var opened: [String: Opened] = [:]

    /// A library video the cut uses.
    func footage(_ file: String, cut: ReelCut, api: API) async throws -> AVURLAsset {
        try await open("\(cut.ref)-\(file)") { try await api.footageURL(ref: cut.ref, file: file) }
    }

    /// The cut's own sound: its music or its voice-over, or the video it is in.
    func sound(_ file: String, cut: ReelCut, api: API) async throws -> AVURLAsset {
        let version = "\(cut.version ?? 1)"
        return try await open("\(cut.ref)-\(version)-sound-\(file)") { try await api.reelMediaURL(ref: cut.ref, file: file, version: version) }
    }

    /// How long each video is. Opening them all at once here also makes the first picture quick.
    func lengths(of files: Set<String>, cut: ReelCut, api: API) async throws -> [String: Double] {
        try await withThrowingTaskGroup(of: (String, Double).self) { group in
            for file in files {
                group.addTask {
                    let asset = try await self.footage(file, cut: cut, api: api)
                    let (length, _) = try await asset.load(.duration, .tracks)
                    return (file, length.seconds)
                }
            }
            var found: [String: Double] = [:]
            for try await (file, length) in group { found[file] = length }
            return found
        }
    }

    /// After a failure everything is asked for again.
    func forget() { opened = [:] }

    private func open(_ key: String, _ link: @escaping @Sendable () async throws -> URL) async throws -> AVURLAsset {
        opened = opened.filter { Date.now.timeIntervalSince($0.value.at) < Self.fresh }
        if let there = opened[key] { return try await there.task.value }
        let task = Task { AVURLAsset(url: try await link()) }
        opened[key] = Opened(task: task, at: .now)
        do {
            return try await task.value
        } catch {
            opened[key] = nil
            throw error
        }
    }
}

/// An edit of the clips as something to play: the shots cut from their footage, with the sound the finished video will
/// have, as near as the website's own preview (components/reels/use-clip-sound.tsx).
enum ClipPlayback {
    /// How far the music goes down under a shot's own sound, and under a voice-over.
    private static let underOwnSound: Float = 0.398
    private static let underVoice: Float = 0.3
    /// A shot keeps its own sound only between these speeds.
    private static let ownSoundSpeeds = 0.5...2.0

    @MainActor
    static func item(_ clips: [CutClip], cut: ReelCut, api: API) async throws -> AVPlayerItem {
        let footage = ClipFootage.shared
        let shots = clips.map { Cut.Shot(mediaId: $0.file, in: $0.in, dur: $0.dur, speed: $0.speed, cropX: $0.cropX, sound: $0.sound) }
        let built = try await LocalCut.build(shots: shots, soundFrom: nil) { try await footage.footage($0, cut: cut, api: api) }
        let whole = built.asset
        let total = try await whole.load(.duration)

        // The music runs from the start whatever the clips do. Without music of its own the cut's sound is the uploaded video's.
        let music = try await add(try await footage.sound(cut.cloudSound == nil ? cut.videoFile : "audio", cut: cut, api: api), to: whole, total: total)
        var voice: AVMutableCompositionTrack?
        if cut.cloudSound?.voice == true {
            voice = try await add(try await footage.sound("voice", cut: cut, api: api), to: whole, total: total)
        }
        let level: Float = voice == nil ? 1 : underVoice
        let mix = music.map { AVMutableAudioMixInputParameters(track: $0) }

        // Someone talking is heard over the music. Where there is none, the sound above already has them.
        if cut.cloudSound?.bed == true {
            var own: AVMutableCompositionTrack?
            for (clip, span) in zip(clips, clips.shownSpans) {
                let at = time(span.from)
                let talks = clip.sound == true && ownSoundSpeeds.contains(clip.speed)
                mix?.setVolume(talks ? level * underOwnSound : level, at: at)
                guard talks else { continue }
                let source = try await footage.footage(clip.file, cut: cut, api: api)
                guard let sound = try await source.loadTracks(withMediaType: .audio).first else { continue }
                let start = time(clip.in)
                let length = min(time(clip.dur), try await sound.load(.timeRange).end - start)
                guard length > .zero else { continue }
                if own == nil { own = whole.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid) }
                try own?.insertTimeRange(CMTimeRange(start: start, duration: length), of: sound, at: at)
                let shown = time(length.seconds / clip.speed)
                own?.scaleTimeRange(CMTimeRange(start: at, duration: length), toDuration: shown)
            }
        } else {
            mix?.setVolume(level, at: .zero)
        }

        let item = AVPlayerItem(asset: whole)
        let video = built.video.mutableCopy() as! AVMutableVideoComposition
        video.customVideoCompositorClass = ClipCompositor.self
        item.videoComposition = video
        item.audioTimePitchAlgorithm = .spectral
        if let mix {
            let audio = AVMutableAudioMix()
            audio.inputParameters = [mix]
            item.audioMix = audio
        }
        return item
    }

    private static func time(_ seconds: Double) -> CMTime { CMTime(seconds: seconds, preferredTimescale: 600) }

    /// Lays a sound under the whole edit, from its start. Nil when the file has no sound.
    @MainActor
    private static func add(_ sound: AVURLAsset, to whole: AVMutableComposition, total: CMTime) async throws -> AVMutableCompositionTrack? {
        guard let source = try await sound.loadTracks(withMediaType: .audio).first else { return nil }
        let length = min(total, try await sound.load(.duration))
        guard length > .zero, let track = whole.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid) else { return nil }
        try track.insertTimeRange(CMTimeRange(start: .zero, duration: length), of: source, at: .zero)
        return track
    }
}

extension API {
    /// A short link to the small copy of a library video the cut uses.
    func footageURL(ref: String, file: String) async throws -> URL {
        var parts = URLComponents(url: Config.appBase.appendingPathComponent("api/reels/media"), resolvingAgainstBaseURL: false)!
        parts.queryItems = [.init(name: "ref", value: ref), .init(name: "footage", value: "1"), .init(name: "file", value: file)]
        return try await redirect(from: parts.url!, failure: "One of the clips could not be opened.")
    }
}
