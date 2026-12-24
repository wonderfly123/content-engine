import AVFoundation
import UIKit

/// A recorded take in a temporary file. The file goes when the take is replaced or the screen is gone.
final class TakeFile: Sendable {
    let url: URL
    let seconds: Double

    init(url: URL, seconds: Double) {
        self.url = url
        self.seconds = seconds
    }

    deinit { try? FileManager.default.removeItem(at: url) }
}

/// Records the reviewer's own voice-over against the cut's video, and plays it back with it.
/// Only one take is kept.
@MainActor
final class VoiceTake: ObservableObject {
    enum Phase: Equatable {
        case idle
        case countdown(Int)
        case recording
        case listening
    }

    @Published private(set) var phase = Phase.idle
    @Published private(set) var take: TakeFile?
    /// Seconds recorded so far.
    @Published private(set) var elapsed = 0.0
    /// How loud the microphone is now, 0 to 1.
    @Published private(set) var level = 0.0
    /// The microphone was refused: only Settings can change that.
    @Published private(set) var refused = false
    @Published private(set) var error: String?

    /// How far past the end of the video a take may run.
    private static let margin = 0.5

    private var task: Task<Void, Never>?
    private var recorder: AVAudioRecorder?
    private var listener: AVAudioPlayer?
    private weak var video: LoopPlayer?
    private var sessionChanged = false
    /// What the screen's sleep setting was before a recording kept it awake.
    private var idleWasOff: Bool?

    var busy: Bool { phase != .idle }

    /// Asks for the microphone the first time, counts down, then records while the video plays muted.
    func record(with video: LoopPlayer) {
        stop()
        self.video = video
        error = nil
        task = Task {
            let allowed = await AVAudioApplication.requestRecordPermission()
            refused = !allowed
            guard allowed, !Task.isCancelled else { return }
            take = nil
            elapsed = 0
            level = 0
            keepAwake()
            for count in [3, 2, 1] {
                phase = .countdown(count)
                try? await Task.sleep(for: .milliseconds(800))
                if Task.isCancelled { return }
            }
            await video.restart()
            if Task.isCancelled { return }
            do {
                try useSession()
                let url = FileManager.default.temporaryDirectory.appendingPathComponent("voice-\(UUID().uuidString).m4a")
                let recorder = try AVAudioRecorder(url: url, settings: [
                    AVFormatIDKey: kAudioFormatMPEG4AAC,
                    AVSampleRateKey: 48_000,
                    AVNumberOfChannelsKey: 1,
                    AVEncoderBitRateKey: 128_000,
                ])
                recorder.isMeteringEnabled = true
                self.recorder = recorder
                video.play()
                guard recorder.record() else { throw UploadError(message: "The recording did not start.") }
                phase = .recording
            } catch {
                stop()
                self.error = "The microphone could not be used. \(error.localizedDescription)"
                return
            }
            let limit = video.takeLength + Self.margin
            while let recorder, recorder.isRecording, recorder.currentTime < limit {
                elapsed = recorder.currentTime
                recorder.updateMeters()
                level = max(0, min(1, (Double(recorder.averagePower(forChannel: 0)) + 50) / 50))
                try? await Task.sleep(for: .milliseconds(50))
                if Task.isCancelled { return }
            }
            stop()
        }
    }

    /// Plays the take with the video from the start, the video muted.
    func listen(with video: LoopPlayer) {
        stop()
        guard let take else { return }
        self.video = video
        error = nil
        phase = .listening
        task = Task {
            await video.restart()
            if Task.isCancelled { return }
            do {
                try useSession()
                let listener = try AVAudioPlayer(contentsOf: take.url)
                self.listener = listener
                video.play()
                guard listener.play() else { throw UploadError(message: "It did not start.") }
            } catch {
                stop()
                self.error = "Your take could not be played. \(error.localizedDescription)"
                return
            }
            while listener?.isPlaying == true {
                try? await Task.sleep(for: .milliseconds(100))
                if Task.isCancelled { return }
            }
            stop()
        }
    }

    /// Ends whatever is going on. A recording is closed properly and kept, unless there is next to nothing in it.
    func stop() {
        task?.cancel()
        task = nil
        if let recorder {
            self.recorder = nil
            recorder.stop()
            // Opening the file is the check that it is whole.
            let seconds = (try? AVAudioPlayer(contentsOf: recorder.url))?.duration ?? 0
            if seconds >= 0.5 {
                take = TakeFile(url: recorder.url, seconds: seconds)
            } else {
                try? FileManager.default.removeItem(at: recorder.url)
                error = "That was too short to keep. Record it again."
            }
        }
        listener?.stop()
        listener = nil
        if phase != .idle { video?.pause() }
        phase = .idle
        level = 0
        if let idleWasOff {
            UIApplication.shared.isIdleTimerDisabled = idleWasOff
            self.idleWasOff = nil
        }
        restoreSession()
    }

    private func keepAwake() {
        if idleWasOff == nil { idleWasOff = UIApplication.shared.isIdleTimerDisabled }
        UIApplication.shared.isIdleTimerDisabled = true
    }

    /// Microphone and speaker together. Headphones still get the sound.
    private func useSession() throws {
        let session = AVAudioSession.sharedInstance()
        sessionChanged = true
        try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothA2DP])
        try session.setActive(true)
    }

    /// Back to what the video players use.
    private func restoreSession() {
        guard sessionChanged else { return }
        sessionChanged = false
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
    }
}

/// "0:07"
func takeClock(_ seconds: Double) -> String {
    let whole = Int(seconds.rounded())
    return String(format: "%d:%02d", whole / 60, whole % 60)
}
