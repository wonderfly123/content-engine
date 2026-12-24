import SwiftUI

/// Final review: the caption, where it goes and when, then schedule.
struct FinalReviewPanel: View {
    let cut: ReelCut
    let brand: Brand
    let api: API
    let video: LoopPlayer
    let done: (String) async -> Void
    /// A save that failed after this screen was left, to be said on the list.
    let lost: (String) -> Void
    /// Fetches the list again after a save that keeps this screen open.
    let changed: () async -> Void

    @State private var caption: String
    @State private var savedCaption: String
    @State private var place: Where
    @State private var autoGraduate: Bool
    @State private var when: Date
    @State private var cover: CoverChoice
    @State private var invited: [String]
    @State private var tagged: [String]
    /// Whether "Collab with" was ever chosen: an untouched, never chosen list is not saved.
    @State private var invitesChosen: Bool
    @State private var suggestions: [CollabSuggestion] = []
    @State private var saving = false
    @State private var busy = false
    @State private var scheduled = false
    @State private var error: String?
    @State private var sendingBack: SendBackStart?
    @FocusState private var typing: Bool

    init(cut: ReelCut, brand: Brand, api: API, video: LoopPlayer, done: @escaping (String) async -> Void, lost: @escaping (String) -> Void, changed: @escaping () async -> Void) {
        self.cut = cut
        self.brand = brand
        self.api = api
        self.video = video
        self.done = done
        self.lost = lost
        self.changed = changed
        _cover = State(initialValue: CoverChoice(at: cut.coverAt, photo: cut.coverAssetId))
        _invited = State(initialValue: cut.startingCollaborators)
        _tagged = State(initialValue: cut.startingUserTags)
        _invitesChosen = State(initialValue: cut.plan != nil || cut.collaborators != nil)
        _caption = State(initialValue: cut.caption ?? "")
        _savedCaption = State(initialValue: cut.caption ?? "")
        let start = cut.startingPlacement
        _place = State(initialValue: start.place)
        _autoGraduate = State(initialValue: start.autoGraduate)
        _when = State(initialValue: cut.startingTime)
    }

    private var story: Bool { cut.isPicture ? cut.isPictureStory : place == .story }
    private var collaborators: [String] { story ? [] : invited }

    private var missing: String? {
        if story { return nil }
        if caption.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return "Add a caption to schedule." }
        if !cut.isPicture && cover.at == nil && cover.photo == nil { return "Pick a cover to schedule." }
        return nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            if cut.isPicture { Text(cut.postsToLine).font(.subheadline).foregroundStyle(.secondary) }
            if !story { captionField }
            if !story && !cut.isPicture {
                CoverSection(cut: cut, api: api, cover: $cover, canChange: brand.canEdit, disabled: busy, video: video, changed: changed)
            }
            if !brand.canEdit {
                Text("Viewers can look and download, not change things.").font(.subheadline).foregroundStyle(.secondary)
            } else {
                if brand.canApprove {
                    if !cut.isPicture { placementPicker }
                    DatePicker("Date and time", selection: $when).tint(.orange)
                    people
                    if let missing { Text(missing).font(.footnote).foregroundStyle(.secondary) }
                }
                actions
                if let error { Text(error).font(.footnote).foregroundStyle(.red) }
            }
        }
        .sheet(item: $sendingBack) { SendBackSheet(cut: cut, api: api, startAt: $0.seconds, done: done) }
        .task { if brand.canApprove { suggestions = await api.collabSuggestions(ref: cut.ref) } }
        .onChange(of: typing) { if !typing { saveCaption() } }
        .onDisappear { saveCaption() }
    }

    private var captionField: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Post caption").font(.headline)
            TextField("Caption for the post", text: $caption, axis: .vertical)
                .lineLimit(4...12)
                .focused($typing)
                .disabled(!brand.canEdit)
                .padding(12)
                .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
            if typing {
                Button("Done") { typing = false }.frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
    }

    private var placementPicker: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("Where it goes")
                Spacer()
                Picker("Where it goes", selection: $place) {
                    ForEach(Where.allCases, id: \.self) { Text($0.label).tag($0) }
                }
            }
            Text(place.help).font(.footnote).foregroundStyle(.secondary)
            if place == .trial {
                ChoiceRow(label: "I move it to everyone myself, in Instagram", picked: !autoGraduate) { autoGraduate = false }
                ChoiceRow(label: "Instagram moves it to everyone when it does well", picked: autoGraduate) { autoGraduate = true }
            }
        }
    }

    /// "Collab with" (not on a Story) and "Tag people" ("Mention people" on a Story). Nothing is filled in by
    /// itself. Under "Collab with" only people on screen are suggested, never an event's or client's account.
    @ViewBuilder private var people: some View {
        if !story {
            AccountField(
                label: "Collab with", names: Binding(get: { invited }, set: { invited = $0; invitesChosen = true }),
                max: 3, tooMany: "Instagram allows up to 3 collaborators on a post.",
                suggestions: suggestions.filter(\.isPersonOnScreen), recents: false, ref: cut.ref, api: api
            )
        }
        AccountField(
            label: story ? "Mention people" : "Tag people", names: $tagged, max: 20,
            tooMany: story ? "You can mention up to 20 people." : "Instagram allows up to 20 people tagged on a post.",
            help: story ? "Public accounts only." : nil, suggestions: suggestions, recents: true, ref: cut.ref, api: api
        )
    }

    private var actions: some View {
        VStack(spacing: 10) {
            if brand.canApprove {
                Button { Task { await schedule() } } label: {
                    HStack {
                        if busy { ProgressView().tint(.white) }
                        Text("Schedule").font(.headline)
                    }
                    .frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.borderedProminent)
                .tint(.orange)
                .disabled(busy || saving || missing != nil)
                // As on the website, only a video's choices can be kept for later.
                if !cut.isPicture {
                    Button { Task { await saveForLater() } } label: {
                        HStack {
                            if saving { ProgressView() }
                            Text("Save for later")
                        }
                        .frame(maxWidth: .infinity, minHeight: 32)
                    }
                    .buttonStyle(.bordered)
                    .disabled(busy || saving || missing != nil)
                }
            } else {
                Text("Only a Brand admin can approve or schedule a video. Ask one to approve it.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            Button { sendingBack = SendBackStart(pausing: video) } label: { Text("Send back to Claude").frame(maxWidth: .infinity, minHeight: 32) }
                .buttonStyle(.bordered)
                .disabled(busy || saving)
        }
    }

    /// Reads the text now, not later: the screen may be gone by the time the server answers.
    private func saveCaption() {
        let text = caption
        guard brand.canEdit, !scheduled, !busy, !saving, text != savedCaption else { return }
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

    /// What the server is sent: a video has a mode, cover and opening text; a picture piece does not.
    private var request: [String: Any] {
        var body: [String: Any] = ["ref": cut.ref, "caption": story ? "" : caption, "when": when.ISO8601Format()]
        if cut.isPicture {
            if story { body["mode"] = ReelMode.story.rawValue }
        } else {
            let burned = cut.hookBurned ?? ""
            body["mode"] = place.mode(autoGraduate: autoGraduate).rawValue
            body["hook"] = cut.local == true ? (cut.hook ?? burned).trimmingCharacters(in: .whitespacesAndNewlines) : burned
            if !story, let coverAt = cover.at { body["coverAt"] = coverAt }
        }
        if !collaborators.isEmpty { body["collaborators"] = collaborators }
        if !tagged.isEmpty { body["userTags"] = tagged }
        return body
    }

    private func saveForLater() async {
        typing = false
        saving = true
        error = nil
        var choices: [String: Any] = [
            "ref": cut.ref, "mode": place.mode(autoGraduate: autoGraduate).rawValue,
            "coverAt": story ? NSNull() : cover.at.map { $0 as Any } ?? NSNull(),
            "userTags": tagged, "caption": story ? "" : caption,
        ]
        if !story && invitesChosen { choices["collaborators"] = invited }
        if cut.local == true { choices["hook"] = (cut.hook ?? cut.hookBurned ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
        do {
            try await api.saveChoices(choices)
            savedCaption = caption
            await done("Saved. Ready to schedule.")
        } catch {
            self.error = error.localizedDescription
        }
        saving = false
    }

    private func schedule() async {
        typing = false
        busy = true
        error = nil
        do {
            let waits = try await api.scheduleCut(request)
            scheduled = true
            await done(waits ? "Approved. The editor adds the text, then it goes on the calendar." : "Approved and on the calendar")
        } catch {
            self.error = error.localizedDescription
        }
        busy = false
    }
}
