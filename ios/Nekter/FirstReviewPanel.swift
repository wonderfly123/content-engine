import SwiftUI

/// Review and edit: record a voice-over or not, pick the opening text and write the caption, then accept or send back.
struct FirstReviewPanel: View {
    let cut: ReelCut
    let brand: Brand
    let api: API
    let video: LoopPlayer
    let done: (String) async -> Void
    /// A caption save that failed after this screen was left, to be said on the list.
    let lost: (String) -> Void

    @State private var caption: String
    /// The trim as saved on this phone; it goes with Accept.
    @State private var keep: [KeptRange]
    @State private var savedCaption: String
    @State private var accepted = false
    @FocusState private var typing: Bool
    @State private var hook: String
    /// What is in the "Or write your own" box.
    @State private var own: String
    @State private var busy = false
    @State private var error: String?
    /// Where the video was when "Send back" was tapped; set while its sheet is up.
    @State private var sendingBack: SendBackStart?
    /// What is happening to the take right now, shown in the button that sends it.
    @State private var sending = ""
    @StateObject private var voice = VoiceTake()

    init(cut: ReelCut, brand: Brand, api: API, video: LoopPlayer, done: @escaping (String) async -> Void, lost: @escaping (String) -> Void) {
        self.cut = cut
        self.brand = brand
        self.api = api
        self.video = video
        self.done = done
        self.lost = lost
        _caption = State(initialValue: cut.caption ?? "")
        _keep = State(initialValue: cut.isPicture ? [] : TrimStore.keep(cut))
        _savedCaption = State(initialValue: cut.caption ?? "")
        let start = cut.hook ?? cut.hookBurned ?? ""
        _hook = State(initialValue: start)
        let chosen = start.trimmingCharacters(in: .whitespacesAndNewlines)
        _own = State(initialValue: (cut.hookOptions ?? []).contains(chosen) ? "" : start)
    }

    /// Whether the opening text can change here (local files, or a cut the server can render again).
    private var extras: Bool { !cut.isPicture && (cut.local == true || cut.cloudExtras == true) }
    /// Accepting without a take adds no voice-over, and takes out one already in the video.
    private var wantsVoice: Bool { !cut.isPicture && (cut.asksForVoiceOver || cut.recorded == true) }

    private var blocked: String? {
        if cut.isPicture {
            if cut.rendering != nil { return "Putting the text and zoom on your pictures…" }
            return (cut.preparing ?? []).isEmpty ? nil : "New pictures are still being added. Accept when they are ready."
        }
        guard cut.rendering != nil else { return nil }
        guard let edit = cut.pendingEdit else { return "Wait for the new video to finish, then accept with your changes." }
        return edit.accept == true || cut.finishing == true ? "You accepted this cut. It is being finished in the background." : nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            if let renderError = cut.renderError, cut.rendering == nil {
                Text("\(renderError) The earlier video is still in place.").font(.footnote).foregroundStyle(.red)
            }
            // As on the website: a cut with its clip list is edited clip by clip there, not trimmed.
            if !cut.isPicture && brand.canEdit && cut.clips != true {
                TrimRow(cut: cut, api: api, keep: $keep, video: video, locked: voice.take != nil, disabled: busy)
            }
            if extras && brand.canEdit { VoiceOverSection(cut: cut, api: api, voice: voice, video: video, keep: keep, disabled: busy) }
            if !cut.isPicture { openingText }
            CaptionSection(text: $caption, editable: brand.canEdit && !busy, none: cut.noCaption, typing: $typing)
            if !brand.canEdit {
                Text("Viewers can look and download, not change things.").font(.subheadline).foregroundStyle(.secondary)
            } else {
                if let blocked { Text(blocked).font(.footnote).foregroundStyle(.secondary) }
                actions
                if let error { Text(error).font(.footnote).foregroundStyle(.red) }
            }
        }
        .sheet(item: $sendingBack) { SendBackSheet(cut: cut, api: api, startAt: $0.seconds, done: done) }
        .onChange(of: typing) { if !typing { saveCaption() } }
        .onDisappear { saveCaption() }
        .onChange(of: keep, initial: true) { video.keep = keep }
        // Leaving in the middle of sending would hide whether it worked.
        .navigationBarBackButtonHidden(busy)
        .preference(key: CutBusy.self, value: busy)
    }

    /// Reads the text now, not later: the screen may be gone by the time the server answers.
    private func saveCaption() {
        let text = caption
        guard brand.canEdit, !accepted, !busy, text != savedCaption else { return }
        savedCaption = text
        Task {
            do {
                try await api.saveCaption(ref: cut.ref, caption: text)
                error = nil
            } catch {
                savedCaption = cut.caption ?? ""
                self.error = error.localizedDescription
                lost("The caption for \(cut.title) was not saved. \(error.localizedDescription)")
            }
        }
    }

    @ViewBuilder private var openingText: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Opening text").font(.headline)
            if extras && brand.canEdit {
                Text("On screen for the first seconds of the video. Optional.").font(.footnote).foregroundStyle(.secondary)
                choice("")
                ForEach(cut.hookOptions ?? [], id: \.self) { choice($0) }
                TextField("Or write your own", text: Binding(get: { own }, set: { own = String($0.prefix(120)); hook = own }), axis: .vertical)
                    .lineLimit(1...4)
                    .padding(12)
                    .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
            } else {
                let burned = cut.hookBurned ?? ""
                Text(burned.isEmpty ? "No text on the video." : "On the video now: \"\(burned)\"").font(.subheadline)
                if let why = cut.extrasNote { Text(why).font(.footnote).foregroundStyle(.secondary) }
            }
        }
    }

    private func choice(_ option: String) -> some View {
        ChoiceRow(label: option.isEmpty ? "None" : option, picked: hook.trimmingCharacters(in: .whitespacesAndNewlines) == option) {
            hook = option
            own = ""
        }
    }

    private var actions: some View {
        VStack(spacing: 10) {
            if wantsVoice && voice.take == nil {
                Text(cut.recorded == true ? "This cut has your voice-over. Accepting without one takes it out." : "This cut is marked for your voice.")
                    .font(.subheadline.weight(.medium))
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if extras && voice.take != nil {
                accept("Accept with voice-over", withTake: true)
                secondAccept
            } else if wantsVoice {
                secondAccept
            } else {
                accept("Accept", withTake: false)
            }
            Button { sendingBack = SendBackStart(pausing: video) } label: { Text("Send back to Claude").frame(maxWidth: .infinity, minHeight: 32) }
                .buttonStyle(.bordered)
                .disabled(busy || (cut.isPicture && cut.rendering != nil))
        }
    }

    private func accept(_ label: String, withTake: Bool) -> some View {
        Button { Task { await send(withTake: withTake) } } label: {
            HStack {
                if busy { ProgressView().tint(.white) }
                Text(busy && !sending.isEmpty ? sending : label).font(.headline)
            }
            .frame(maxWidth: .infinity, minHeight: 44)
        }
        .buttonStyle(.borderedProminent)
        .tint(.orange)
        .disabled(busy || blocked != nil || voice.busy)
    }

    private var secondAccept: some View {
        Button { Task { await send(withTake: false) } } label: {
            Text("Accept without voice-over").frame(maxWidth: .infinity, minHeight: 32)
        }
        .buttonStyle(.bordered)
        .disabled(busy || blocked != nil || voice.busy)
    }

    private func send(withTake: Bool) async {
        typing = false
        busy = true
        error = nil
        sending = withTake ? "Uploading your recording…" : ""
        do {
            // Where the text cannot change here, the text already on the video goes back as it is.
            let text = cut.isPicture ? "" : extras ? hook.trimmingCharacters(in: .whitespacesAndNewlines) : cut.hookBurned ?? ""
            var recording: Data?
            if withTake {
                guard let take = voice.take else { throw UploadError(message: "Record your voice-over first.") }
                recording = try Data(contentsOf: take.url)
            }
            // The caption goes first: an accepted cut has left this screen.
            if caption != savedCaption {
                try await api.saveCaption(ref: cut.ref, caption: caption)
                savedCaption = caption
            }
            try await api.accept(cut, hook: text, keep: keep, recording: recording) { sending = "Accepting…" }
            accepted = true
            TrimStore.forget(cut)
            await done(withTake ? "Accepted with your voice-over. You'll see it again in Final review." : "Accepted. You'll see it again in Final review.")
        } catch {
            self.error = error.localizedDescription
        }
        sending = ""
        busy = false
    }
}

/// One option in a short pick-one list.
struct ChoiceRow: View {
    let label: String
    let picked: Bool
    let pick: () -> Void

    var body: some View {
        Button(action: pick) {
            HStack {
                Text(label).multilineTextAlignment(.leading)
                Spacer()
                if picked { Image(systemName: "checkmark").foregroundStyle(.orange) }
            }
            .padding(12)
            .background(picked ? AnyShapeStyle(.orange.opacity(0.15)) : AnyShapeStyle(.quaternary), in: RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(picked ? .isSelected : [])
    }
}
