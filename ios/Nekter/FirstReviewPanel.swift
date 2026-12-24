import SwiftUI

/// Review and edit: pick the opening text, then accept or send back.
struct FirstReviewPanel: View {
    let cut: ReelCut
    let brand: Brand
    let api: API
    let done: (String) async -> Void
    let close: () -> Void

    @State private var hook: String
    /// What is in the "Or write your own" box.
    @State private var own: String
    @State private var busy = false
    @State private var error: String?
    @State private var sendingBack = false

    init(cut: ReelCut, brand: Brand, api: API, done: @escaping (String) async -> Void, close: @escaping () -> Void) {
        self.cut = cut
        self.brand = brand
        self.api = api
        self.done = done
        self.close = close
        let start = cut.hook ?? cut.hookBurned ?? ""
        _hook = State(initialValue: start)
        let chosen = start.trimmingCharacters(in: .whitespacesAndNewlines)
        _own = State(initialValue: (cut.hookOptions ?? []).contains(chosen) ? "" : start)
    }

    /// Whether the opening text can change here (local files, or a cut the server can render again).
    private var extras: Bool { !cut.isPicture && (cut.local == true || cut.cloudExtras == true) }
    /// Accepting from the phone never adds a voice-over, and takes out one already in the video.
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
            if !brand.canEdit {
                Text("Viewers can look and download, not change things.").font(.subheadline).foregroundStyle(.secondary)
            } else {
                if !cut.isPicture { openingText }
                if let blocked { Text(blocked).font(.footnote).foregroundStyle(.secondary) }
                actions
                if let error { Text(error).font(.footnote).foregroundStyle(.red) }
            }
        }
        .sheet(isPresented: $sendingBack) { SendBackSheet(cut: cut, api: api, done: done) }
    }

    @ViewBuilder private var openingText: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Opening text").font(.headline)
            if extras {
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
            if wantsVoice {
                Text(cut.recorded == true ? "This cut has your voice-over. Accepting from the phone takes it out." : "This cut is marked for your voice.")
                    .font(.subheadline.weight(.medium))
                    .frame(maxWidth: .infinity, alignment: .leading)
                accept("Accept without voice-over")
                Button { close() } label: { Text("Record on the website").frame(maxWidth: .infinity, minHeight: 32) }
                    .buttonStyle(.bordered)
                    .disabled(busy)
            } else {
                accept("Accept")
            }
            Button { sendingBack = true } label: { Text("Send back to Claude").frame(maxWidth: .infinity, minHeight: 32) }
                .buttonStyle(.bordered)
                .disabled(busy || (cut.isPicture && cut.rendering != nil))
        }
    }

    private func accept(_ label: String) -> some View {
        Button { Task { await send() } } label: {
            HStack {
                if busy { ProgressView().tint(.white) }
                Text(label).font(.headline)
            }
            .frame(maxWidth: .infinity, minHeight: 44)
        }
        .buttonStyle(.borderedProminent)
        .tint(.orange)
        .disabled(busy || blocked != nil)
    }

    private func send() async {
        busy = true
        error = nil
        do {
            // Where the text cannot change here, the text already on the video goes back as it is.
            let text = cut.isPicture ? "" : extras ? hook.trimmingCharacters(in: .whitespacesAndNewlines) : cut.hookBurned ?? ""
            try await api.accept(cut, hook: text)
            await done("Accepted. You'll see it again in Final review.")
        } catch {
            self.error = error.localizedDescription
        }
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
