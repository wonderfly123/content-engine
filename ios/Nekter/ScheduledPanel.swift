import SwiftUI

/// A cut on the calendar, or already posted. While its post is still waiting, a Brand admin changes it
/// here and "Save changes" sends what differs; otherwise everything is to read.
struct ScheduledPanel: View {
    let cut: ReelCut
    let brand: Brand
    let api: API
    let video: LoopPlayer
    let done: (String) async -> Void
    /// The calendar's post, when it was opened from there.
    var post: CalendarPost?
    /// Takes the cut a save returned and refreshes the lists.
    let changed: (ReelCut) async -> Void

    @Environment(\.openURL) private var openURL
    @State private var choices: CutChoices
    /// The post as the server last had it.
    @State private var live: PostState?
    @State private var unread = false
    @State private var saving = false
    @State private var justSaved = false
    @State private var confirming = false
    @State private var busy = false
    @State private var error: String?
    @FocusState private var typing: Bool

    init(cut: ReelCut, brand: Brand, api: API, video: LoopPlayer, done: @escaping (String) async -> Void, post: CalendarPost?, changed: @escaping (ReelCut) async -> Void) {
        self.cut = cut
        self.brand = brand
        self.api = api
        self.video = video
        self.done = done
        self.post = post
        self.changed = changed
        _choices = State(initialValue: .recorded(cut, time: post?.date ?? cut.scheduledDate ?? .distantPast))
    }

    /// The post's own time wins over the cut's copy of it.
    private var time: Date? { live?.date ?? post?.date ?? cut.scheduledDate }
    private var saved: CutChoices { .recorded(cut, time: time ?? .distantPast) }

    /// queued, publishing, published or failed; nil until it is known.
    private var status: String? {
        if cut.stage == "posted" { return "published" }
        if let status = live?.status ?? post?.status { return status }
        // The post could not be read: the server still refuses what it must.
        return unread && (time ?? .distantPast) > Date() ? "queued" : nil
    }

    private var editable: Bool { brand.canApprove && status == "queued" }

    private var sections: CutEditable {
        guard editable else { return [] }
        return cut.isPicture ? [.caption, .time, .people] : [.caption, .cover, .place, .time, .people]
    }

    private var dirty: Bool { !choices.changes(since: saved, on: cut).isEmpty }

    /// Why what is on screen cannot be saved.
    private var missing: String? {
        if cut.isPictureStory || (!cut.isPicture && choices.place == .story) { return nil }
        let fromStory = !cut.isPicture && saved.place == .story
        if (fromStory || choices.caption != saved.caption) && choices.caption.trimmed.isEmpty { return "Add a caption to save." }
        if fromStory && choices.cover.at == nil && choices.cover.photo == nil { return "Pick a cover to save." }
        return nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            if status == "publishing" { Text("Publishing now").font(.subheadline.weight(.medium)).foregroundStyle(.secondary) }
            if status == "failed" {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Failed").font(.subheadline.weight(.medium)).foregroundStyle(.red)
                    if let why = live?.publishError, !why.isEmpty { Text(why).font(.footnote).foregroundStyle(.red) }
                    Text("It didn't go out. Unschedule it to change it.").font(.footnote).foregroundStyle(.secondary)
                }
            }
            CutSections(
                cut: cut, api: api, brandID: brand.id, choices: $choices, editable: sections, shownPlace: cut.destination, shownTime: time,
                noPeople: "None", coverSaves: false, typing: $typing, video: video, busy: saving || busy
            )
            .disabled(saving)
            actions
        }
        .task(id: "\(cut.postId ?? "")-\(cut.stage)-\(post?.status ?? "")-\(post?.scheduledFor ?? "")") { await read() }
        .task(id: justSaved) {
            guard justSaved else { return }
            try? await Task.sleep(for: .seconds(3))
            if !Task.isCancelled { justSaved = false }
        }
        .onChange(of: saved) { old, new in choices.follow(from: old, to: new) }
        .navigationBarBackButtonHidden(saving || busy)
        .confirmationDialog("Unschedule this post?", isPresented: $confirming, titleVisibility: .visible) {
            Button("Unschedule", role: .destructive) { Task { await unschedule() } }
        }
    }

    @ViewBuilder private var actions: some View {
        VStack(spacing: 10) {
            if let link = live?.permalink ?? post?.permalink {
                Button { openURL(link) } label: {
                    Text("Open on Instagram").font(.headline).frame(maxWidth: .infinity, minHeight: 36)
                }
                .buttonStyle(.borderedProminent)
                .tint(.orange)
            }
            if editable {
                if let missing { Text(missing).font(.footnote).foregroundStyle(.secondary) }
                Button { Task { await save() } } label: {
                    HStack {
                        if saving { ProgressView().tint(.white) }
                        Text("Save changes").font(.headline)
                    }
                    .frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.borderedProminent)
                .tint(.orange)
                .disabled(saving || busy || !dirty || missing != nil)
                if justSaved && !dirty { Label("Saved", systemImage: "checkmark").font(.footnote).foregroundStyle(.green) }
            }
            if cut.stage == "scheduled" {
                if !brand.canApprove {
                    Text("Only a Brand admin can change or unschedule it.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else if status != "publishing" && status != "published" {
                    Button { confirming = true } label: {
                        HStack {
                            if busy { ProgressView() }
                            Text("Unschedule")
                        }
                        .frame(maxWidth: .infinity, minHeight: 32)
                    }
                    .buttonStyle(.bordered)
                    .tint(.secondary)
                    .disabled(busy || saving)
                    Text("Takes it off the calendar and back to Final review.").font(.footnote).foregroundStyle(.secondary)
                }
            }
            if let error { Text(error).font(.footnote).foregroundStyle(.red) }
        }
    }

    private func read() async {
        guard let id = cut.postId else {
            unread = true
            return
        }
        do {
            live = try await api.postState(id)
            unread = false
        } catch {
            if !Task.isCancelled { unread = true }
        }
    }

    private func save() async {
        typing = false
        let body = choices.changes(since: saved, on: cut)
        guard !body.isEmpty else { return }
        saving = true
        justSaved = false
        error = nil
        do {
            let updated = try await api.editScheduled(ref: cut.ref, changes: body)
            let at = updated.scheduledDate ?? choices.when
            live?.scheduledFor = updated.scheduledFor ?? at.ISO8601Format()
            choices = .recorded(updated, time: at)
            justSaved = true
            await changed(updated)
        } catch {
            self.error = error.localizedDescription
        }
        saving = false
    }

    private func unschedule() async {
        busy = true
        error = nil
        do {
            try await api.unscheduleCut(ref: cut.ref)
            await done("Unscheduled. It's back in Final review.")
        } catch {
            self.error = error.localizedDescription
        }
        busy = false
    }
}
