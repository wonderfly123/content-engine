import SwiftUI

/// What a calendar row opens. A scheduled or planned cut opens as it does from Review; anything
/// else (posted, failed, going out, or no cut) opens as a plain look at the post.
struct CalendarEntryView: View {
    @ObservedObject var model: CalendarModel
    @ObservedObject var reviews: ReviewModel
    let route: CalendarRoute
    let brand: Brand
    let api: API
    let done: (String) async -> Void
    let moved: (Date) async -> Void
    let close: () -> Void

    var body: some View {
        switch route {
        case .planned(let ref):
            CutDetailView(model: reviews, ref: ref, page: .final, brand: brand, api: api, done: done, close: close)
        case .post(let id):
            if let post = model.posts.first(where: { $0.id == id }) {
                let cut = CalendarModel.cut(for: post, in: reviews.cuts)
                if let cut, post.queued, cut.stage == "scheduled", cut.canOpen {
                    CutDetailView(model: reviews, ref: cut.ref, page: .scheduled, brand: brand, api: api, done: done, close: close, post: post, moved: moved)
                } else {
                    PostDetailView(post: post, cut: cut, picture: model.pictures[post.draftId], reason: model.reasons[post.id], brand: brand, api: api, moved: moved)
                }
            } else {
                Color.clear.onAppear { close() }
            }
        }
    }
}

/// One post: its video or pictures when the phone has them, when and where it goes, and its caption.
struct PostDetailView: View {
    let post: CalendarPost
    let cut: ReelCut?
    let picture: String?
    let reason: String?
    let brand: Brand
    let api: API
    let moved: (Date) async -> Void

    @Environment(\.openURL) private var openURL
    @StateObject private var player = LoopPlayer()

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(post.name(cut)).font(.title3.bold())
                    Text("\(post.date.formatted(date: .abbreviated, time: .shortened)) · \(post.whereText(cut))")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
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
    }

    private var locked: String {
        switch post.status {
        case "published": return "Already posted: the time can't change."
        case "failed": return "It didn't go out, so it can't be moved here."
        default: return "Going out now."
        }
    }

    @ViewBuilder private var media: some View {
        if let cut, cut.canOpen {
            if cut.isPicture { SlidePager(cut: cut, api: api) } else { LoopVideo(cut: cut, api: api, maxHeight: 440, player: player) }
        } else if picture != nil {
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
        let story = post.whereText(cut) == "Story"
        let names = post.collaborators(cut)
        let tags = post.tags(cut)
        if !story && !names.isEmpty {
            Text("Collab with \(names.map { "@\($0)" }.joined(separator: ", "))").font(.subheadline).foregroundStyle(.secondary)
        }
        if !tags.isEmpty {
            Text("\(story ? "Mentions" : "Tagged") \(tags.map { "@\($0)" }.joined(separator: ", "))").font(.subheadline).foregroundStyle(.secondary)
        }
        if !story {
            let caption = post.captionText(cut)
            Text(caption.isEmpty ? "No caption." : caption)
                .font(.subheadline)
                .foregroundStyle(caption.isEmpty ? Color.secondary : Color.primary)
                .textSelection(.enabled)
        }
    }
}
