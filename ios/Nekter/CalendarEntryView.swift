import SwiftUI

/// What a calendar row opens. A post with a cut, and a planned cut, open on the same screen as from
/// Review; a post with no cut opens as a plain look at it.
struct CalendarEntryView: View {
    @ObservedObject var model: CalendarModel
    @ObservedObject var reviews: ReviewModel
    let route: CalendarRoute
    let brand: Brand
    let api: API
    let done: (String) async -> Void
    let moved: (Date) async -> Void
    let saved: (ReelCut) async -> Void
    let close: () -> Void
    /// The post as last listed: a save can move it to a month that is still being fetched.
    @State private var kept: CalendarPost?

    var body: some View {
        switch route {
        case .planned(let ref):
            CutDetailView(model: reviews, ref: ref, page: .final, brand: brand, api: api, done: done, close: close)
        case .post(let id):
            let listed = model.posts.first { $0.id == id }
            Group {
                if let post = listed ?? kept.flatMap({ model.loading || CalendarModel.cut(for: $0, in: reviews.cuts) != nil ? $0 : nil }) {
                    if let cut = CalendarModel.cut(for: post, in: reviews.cuts), cut.canOpen {
                        CutDetailView(model: reviews, ref: cut.ref, page: .scheduled, brand: brand, api: api, done: done, close: close, post: post, saved: saved)
                    } else {
                        // Cancel is only for a post known to have no cut: the cuts have to have been read.
                        let noCut = brand.slug != nil && !reviews.loading && reviews.error == nil && !reviews.cuts.contains { $0.postId == post.id }
                        PostDetailView(post: post, picture: model.pictures[post.draftId], reason: model.reasons[post.id], noCut: noCut, brand: brand, api: api, moved: moved, done: done)
                    }
                } else {
                    Color.clear.onAppear { close() }
                }
            }
            .onChange(of: listed, initial: true) { if let listed { kept = listed } }
        }
    }
}

/// A post with no cut behind it: its picture, when and where it goes, and its caption.
struct PostDetailView: View {
    let post: CalendarPost
    let picture: String?
    let reason: String?
    /// No cut is behind this post, so there is no Unschedule for it elsewhere.
    let noCut: Bool
    let brand: Brand
    let api: API
    let moved: (Date) async -> Void
    let done: (String) async -> Void

    @Environment(\.openURL) private var openURL
    @State private var confirmingCancel = false
    @State private var cancelling = false
    @State private var cancelError: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(post.name(nil)).font(.title3.bold())
                    Text(post.date.formatted(date: .abbreviated, time: .shortened)).font(.subheadline)
                }
                if post.status == "published" && post.destination(nil) != .story { PostedNumbers(postID: post.id, api: api) }
                WhereItGoes(place: post.destination(nil))
                if let status = post.statusLabel {
                    Text(status).font(.subheadline.weight(.medium)).foregroundStyle(post.status == "failed" ? Color.red : Color.secondary)
                }
                if post.status == "failed", let reason, !reason.isEmpty {
                    Text(reason).font(.footnote).foregroundStyle(.red)
                }
                media
                if let url = post.permalink {
                    Button { openURL(url) } label: {
                        Text("Open on Instagram").font(.headline).frame(maxWidth: .infinity, minHeight: 36)
                    }
                    .buttonStyle(.borderedProminent)
                }
                if post.queued {
                    if brand.canApprove {
                        ChangeTimeButton(post: post, api: api, moved: moved)
                            .disabled(cancelling)
                        if noCut { cancelSection }
                    } else {
                        Text("A brand admin can move it.").font(.footnote).foregroundStyle(.secondary)
                    }
                } else {
                    Text(locked).font(.footnote).foregroundStyle(.secondary)
                }
                details
            }
            .padding(16)
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .navigationBarBackButtonHidden(cancelling)
        .confirmationDialog("Cancel this post? It comes off the calendar and will not be posted. You can't undo this.", isPresented: $confirmingCancel, titleVisibility: .visible) {
            Button("Cancel this post", role: .destructive) { Task { await cancel() } }
            Button("Keep", role: .cancel) {}
        }
    }

    @ViewBuilder private var cancelSection: some View {
        if let cancelError { Text(cancelError).font(.footnote).foregroundStyle(.red) }
        Button(role: .destructive) { confirmingCancel = true } label: {
            HStack {
                if cancelling { ProgressView() }
                Text("Cancel this post").font(.headline)
            }
            .frame(maxWidth: .infinity, minHeight: 36)
        }
        .buttonStyle(.bordered)
        .tint(.red)
        .disabled(cancelling)
    }

    private func cancel() async {
        cancelling = true
        cancelError = nil
        do {
            try await api.cancelPost(post.id)
            await done("Post cancelled")
        } catch {
            // The route answers a post that already started with a code, not words.
            cancelError = error.localizedDescription == "The server answered 409." ? "It is already going out, so it can't be cancelled." : error.localizedDescription
            cancelling = false
        }
    }

    private var locked: String {
        switch post.status {
        case "published": return "Already posted: the time can't change."
        case "failed": return "It didn't go out, so it can't be moved here."
        default: return "Going out now."
        }
    }

    @ViewBuilder private var media: some View {
        if picture != nil {
            DraftPicture(draftID: post.draftId, link: picture)
                .aspectRatio(4.0 / 5.0, contentMode: .fit)
                .frame(maxWidth: 240)
                .clipShape(RoundedRectangle(cornerRadius: 12))
                .frame(maxWidth: .infinity)
        } else {
            Text("No preview for this post.").font(.footnote).foregroundStyle(.secondary)
        }
    }

    @ViewBuilder private var details: some View {
        let story = post.destination(nil) == .story
        let names = post.collaborators(nil)
        let tags = post.tags(nil)
        if !story && !names.isEmpty {
            Text("Collab with \(names.map { "@\($0)" }.joined(separator: ", "))").font(.subheadline).foregroundStyle(.secondary)
        }
        if !tags.isEmpty {
            Text("\(story ? "Mentions" : "Tagged") \(tags.map { "@\($0)" }.joined(separator: ", "))").font(.subheadline).foregroundStyle(.secondary)
        }
        if !story {
            let caption = post.captionText(nil)
            Text(caption.isEmpty ? "No caption." : caption)
                .font(.subheadline)
                .foregroundStyle(caption.isEmpty ? Color.secondary : Color.primary)
                .textSelection(.enabled)
        }
    }
}
