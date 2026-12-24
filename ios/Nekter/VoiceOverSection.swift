import SwiftUI

/// Review and edit's voice-over: the script to read, and the take recorded on this phone.
struct VoiceOverSection: View {
    let cut: ReelCut
    let api: API
    @ObservedObject var voice: VoiceTake
    let video: LoopPlayer
    /// The parts a saved trim keeps.
    let keep: [KeptRange]
    let disabled: Bool

    @State private var script: String
    @State private var savedScript: String
    @State private var error: String?
    @State private var videoReady = false
    @State private var recorder: VoiceRecorderScreen.Start?
    @FocusState private var typing: Bool

    /// The server keeps a changed script only for a cut whose files it has (PATCH save_voice_script);
    /// for the others the changes are kept on this phone.
    private var serverKeeps: Bool { cut.local == true }
    private var phoneKey: String { "voiceScript.\(cut.ref).\(cut.version ?? 1)" }
    /// The most the server takes.
    private static let longest = 2000

    init(cut: ReelCut, api: API, voice: VoiceTake, video: LoopPlayer, keep: [KeptRange], disabled: Bool) {
        self.cut = cut
        self.api = api
        self.voice = voice
        self.video = video
        self.keep = keep
        self.disabled = disabled
        let written = cut.voiceScript ?? ""
        let kept = cut.local == true
            ? (written.isEmpty ? nil : written)
            : UserDefaults.standard.string(forKey: "voiceScript.\(cut.ref).\(cut.version ?? 1)")
        let start = kept ?? cut.script ?? ""
        _script = State(initialValue: start)
        _savedScript = State(initialValue: start)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Voice-over").font(.headline)
            Text("The video plays without sound while you record, so your read lines up with the picture.")
                .font(.footnote)
                .foregroundStyle(.secondary)
            TextField("No draft script for this cut. Talk through what the footage shows.", text: $script, axis: .vertical)
                .font(.title3)
                .focused($typing)
                .padding(12)
                .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
            if typing {
                Button("Done") { typing = false }.frame(maxWidth: .infinity, alignment: .trailing)
            }
            if !serverKeeps && script != (cut.script ?? "") {
                Text("Your changes to the script stay on this phone.").font(.footnote).foregroundStyle(.secondary)
            }
            if let take = voice.take {
                Text("Your take: \(takeClock(take.seconds))").font(.subheadline.weight(.medium))
                HStack(spacing: 10) {
                    open(.listen, "Listen", "play.fill")
                    open(.record, "Record again", "arrow.counterclockwise")
                }
            } else {
                Button { typing = false; recorder = .record } label: {
                    Label("Record voice-over", systemImage: "mic.fill").font(.headline).frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.borderedProminent)
                .tint(.orange)
                .disabled(disabled || !videoReady)
            }
            if let error { Text(error).font(.footnote).foregroundStyle(.red) }
        }
        .onReceive(video.$ready) { videoReady = $0 }
        .onChange(of: typing) { if !typing { save() } }
        .onDisappear { save() }
        .fullScreenCover(item: $recorder) { start in
            VoiceRecorderScreen(start: start, script: script.trimmingCharacters(in: .whitespacesAndNewlines), keep: keep, voice: voice, video: video)
        }
    }

    private func open(_ start: VoiceRecorderScreen.Start, _ label: String, _ icon: String) -> some View {
        Button { typing = false; recorder = start } label: {
            Label(label, systemImage: icon).frame(maxWidth: .infinity, minHeight: 32)
        }
        .buttonStyle(.bordered)
        .disabled(disabled || !videoReady)
    }

    private func save() {
        let text = script
        guard text != savedScript else { return }
        guard serverKeeps else {
            savedScript = text
            UserDefaults.standard.set(text, forKey: phoneKey)
            return
        }
        // The server counts characters as the website does (UTF-16).
        guard text.utf16.count <= Self.longest else {
            error = "The script is over \(Self.longest) characters. Shorten it to save it."
            return
        }
        savedScript = text
        Task {
            do {
                try await api.saveVoiceScript(ref: cut.ref, script: text)
                error = nil
            } catch {
                savedScript = cut.voiceScript ?? cut.script ?? ""
                self.error = "Your changes to the script could not be saved. \(error.localizedDescription)"
            }
        }
    }
}
