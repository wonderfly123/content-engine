import AVFoundation
import SwiftUI

/// The recording screen: the video on top, the script to read, and the buttons for the take.
struct VoiceRecorderScreen: View {
    /// What the screen does as soon as it opens.
    enum Start: String, Identifiable {
        case record, listen
        var id: String { rawValue }
    }

    let start: Start
    let script: String
    /// The parts of the video a saved trim keeps; empty for all of it.
    let keep: [ReelCut.Edits.Range]
    @ObservedObject var voice: VoiceTake
    @ObservedObject var video: LoopPlayer
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL

    var body: some View {
        GeometryReader { screen in
            VStack(spacing: 12) {
                PlayerSurface(player: video.player)
                    .aspectRatio(video.aspect, contentMode: .fit)
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                    .frame(maxWidth: .infinity, maxHeight: screen.size.height * 0.4)
                ScrollView {
                    Text(script.isEmpty ? "No draft script for this cut. Talk through what the footage shows." : script)
                        .font(.title2)
                        .foregroundStyle(script.isEmpty ? .secondary : .primary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(12)
                }
                .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
                controls
            }
            .padding(16)
        }
        .onAppear {
            video.hold(keep: keep)
            if start == .record { voice.record(with: video) } else { voice.listen(with: video) }
        }
        .onDisappear {
            voice.stop()
            video.release()
        }
        // Leaving the app, or a phone call, ends the take where it is.
        .onChange(of: scenePhase) { if scenePhase != .active && voice.busy { voice.stop() } }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification).receive(on: DispatchQueue.main)) { note in
            let type = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            if type == AVAudioSession.InterruptionType.began.rawValue { voice.stop() }
        }
    }

    @ViewBuilder private var controls: some View {
        VStack(spacing: 10) {
            if voice.refused {
                Text("Nekter can't use the microphone. Turn it on in Settings, then record.")
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .multilineTextAlignment(.center)
                big("Open Settings") { if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) } }
            }
            if let error = voice.error { Text(error).font(.footnote).foregroundStyle(.red).multilineTextAlignment(.center) }
            switch voice.phase {
            case .countdown(let count):
                Text("Get ready… \(count)").font(.title2.bold()).monospacedDigit()
                small("Cancel") { voice.stop() }
            case .recording:
                HStack(spacing: 12) {
                    Image(systemName: "record.circle.fill").foregroundStyle(.red)
                    Text("\(takeClock(voice.elapsed)) of \(takeClock(video.takeLength))").font(.headline).monospacedDigit()
                    ProgressView(value: voice.level).tint(.orange).accessibilityLabel("Microphone level")
                }
                big("Stop") { voice.stop() }
            case .listening:
                big("Stop") { voice.stop() }
            case .idle:
                if let take = voice.take {
                    Text("Your take: \(takeClock(take.seconds))").font(.subheadline.weight(.medium))
                    HStack(spacing: 10) {
                        small("Listen") { voice.listen(with: video) }
                        small("Record again") { voice.record(with: video) }
                    }
                    big("Use this take") { dismiss() }
                } else {
                    big("Record") { voice.record(with: video) }
                    small("Close") { dismiss() }
                }
            }
        }
    }

    private func big(_ label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { Text(label).font(.headline).frame(maxWidth: .infinity, minHeight: 44) }
            .buttonStyle(.borderedProminent)
            .tint(.orange)
    }

    private func small(_ label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { Text(label).frame(maxWidth: .infinity, minHeight: 32) }
            .buttonStyle(.bordered)
    }
}
