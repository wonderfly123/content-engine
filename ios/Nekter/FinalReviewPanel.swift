import SwiftUI

/// Final review: the caption, where it goes and when, then schedule.
struct FinalReviewPanel: View {
    let cut: ReelCut
    let brand: Brand
    let api: API
    let done: (String) async -> Void
    /// A save that failed after this screen was left, to be said on the list.
    let lost: (String) -> Void

    @State private var caption: String
    @State private var savedCaption: String
    @State private var place: Where
    @State private var autoGraduate: Bool
    @State private var when: Date
    @State private var busy = false
    @State private var scheduled = false
    @State private var error: String?
    @State private var sendingBack = false
    @FocusState private var typing: Bool

    init(cut: ReelCut, brand: Brand, api: API, done: @escaping (String) async -> Void, lost: @escaping (String) -> Void) {
        self.cut = cut
        self.brand = brand
        self.api = api
        self.done = done
        self.lost = lost
        _caption = State(initialValue: cut.caption ?? "")
        _savedCaption = State(initialValue: cut.caption ?? "")
        let start = cut.startingPlacement
        _place = State(initialValue: start.place)
        _autoGraduate = State(initialValue: start.autoGraduate)
        _when = State(initialValue: cut.startingTime)
    }

    private var story: Bool { cut.isPicture ? cut.isPictureStory : place == .story }
    private var collaborators: [String] { story ? [] : cut.startingCollaborators }

    private var missing: String? {
        if story { return nil }
        if caption.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return "Add a caption to schedule." }
        if !cut.isPicture && cut.coverAt == nil && cut.coverAssetId == nil { return "Pick a cover on the website to schedule." }
        return nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            if cut.isPicture { Text(cut.postsToLine).font(.subheadline).foregroundStyle(.secondary) }
            if !story { captionField }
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
        .sheet(isPresented: $sendingBack) { SendBackSheet(cut: cut, api: api, done: done) }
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

    @ViewBuilder private var people: some View {
        if !collaborators.isEmpty {
            Text("Collab with \(collaborators.map { "@\($0)" }.joined(separator: ", "))").font(.footnote).foregroundStyle(.secondary)
        }
        if !cut.startingUserTags.isEmpty {
            Text("\(story ? "Mentions" : "Tagged") \(cut.startingUserTags.map { "@\($0)" }.joined(separator: ", "))").font(.footnote).foregroundStyle(.secondary)
        }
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
                .disabled(busy || missing != nil)
            } else {
                Text("Only a Brand admin can approve or schedule a video. Ask one to approve it.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            Button { sendingBack = true } label: { Text("Send back to Claude").frame(maxWidth: .infinity, minHeight: 32) }
                .buttonStyle(.bordered)
                .disabled(busy)
        }
    }

    /// Reads the text now, not later: the screen may be gone by the time the server answers.
    private func saveCaption() {
        let text = caption
        guard brand.canEdit, !scheduled, !busy, text != savedCaption else { return }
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
            if !story, let coverAt = cut.coverAt { body["coverAt"] = coverAt }
        }
        if !collaborators.isEmpty { body["collaborators"] = collaborators }
        if !cut.startingUserTags.isEmpty { body["userTags"] = cut.startingUserTags }
        return body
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
