import SwiftUI

/// One cut opened, the same screen at every stage: title and stage, the video or pictures, the sections,
/// and what the stage offers.
struct CutDetailView: View {
    @ObservedObject var model: ReviewModel
    let ref: String
    /// The list it was opened from.
    let page: ReviewPage
    let brand: Brand
    let api: API
    let done: (String) async -> Void
    let close: () -> Void
    /// Set when opened from the calendar: its post, and what to refresh there after a change.
    var post: CalendarPost?
    var saved: (ReelCut) async -> Void = { _ in }
    /// The whole screen's height, which the keyboard does not change.
    @State private var screenHeight: CGFloat = 800
    /// Kept here without being watched, so the video's clock does not redraw the whole screen.
    @StateObject private var video = VideoHolder()
    @StateObject private var actions = CutMenuActions()

    private var cut: ReelCut? {
        model.cuts.first { cut in
            guard cut.ref == ref && cut.canOpen else { return false }
            // The calendar's post may have gone out already, which no review list holds.
            guard let post else { return cut.listed(on: page) }
            return cut.postId == post.id && (cut.stage == "scheduled" || cut.stage == "posted")
        }
    }

    var body: some View {
        ScrollView {
            if let cut {
                VStack(alignment: .leading, spacing: 16) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(cut.title).font(.title3.bold())
                        Text("\(humanizeJob(cut.job)) · \(cut.subtitle)").font(.subheadline).foregroundStyle(.secondary)
                        StageTag(cut: cut).padding(.top, 6)
                    }
                    CutActionStatus(actions: actions)
                    if let id = postedID(cut) { PostedNumbers(postID: id, api: api) }
                    if cut.isPicture { SlidePager(cut: cut, api: api) } else { LoopVideo(cut: cut, api: api, maxHeight: screenHeight * 0.7, player: video.player) }
                    panel(cut).id("\(cut.ref)-\(cut.stage)")
                        // A trim or clip edit belongs to Review and edit; the next stage plays its video whole.
                        .onChange(of: cut.stage) {
                            video.player.keep = []
                            video.player.clips = nil
                        }
                }
                .padding(16)
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .background {
            Color.clear
                .ignoresSafeArea()
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { screenHeight = $0 }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .modifier(CutMenu(cut: cut, brand: brand, api: api, actions: actions, done: done))
        // The cut left this list (approved or sent back somewhere else): the screen closes, as on the website.
        .onChange(of: cut == nil) { if cut == nil { close() } }
    }

    /// The post whose numbers to show: a cut that has gone out. A Story has none on the website.
    private func postedID(_ cut: ReelCut) -> String? {
        guard cut.stage == "posted" || post?.status == "published" else { return nil }
        guard cut.destination != .story, !cut.isPictureStory else { return nil }
        return post?.id ?? cut.postId
    }

    @ViewBuilder private func panel(_ cut: ReelCut) -> some View {
        if cut.sentBack || cut.stage == "editing" {
            SentBackPanel(cut: cut)
        } else if cut.inFirstReview {
            FirstReviewPanel(cut: cut, brand: brand, api: api, video: video.player, done: done, lost: { model.saveError = $0 })
        } else if cut.stage == "final_review" {
            FinalReviewPanel(cut: cut, brand: brand, api: api, video: video.player, done: done, lost: { model.saveError = $0 }, changed: reload)
        } else {
            ScheduledPanel(cut: cut, brand: brand, api: api, video: video.player, done: done, post: post) { updated in
                model.replace(updated)
                await reload()
                await saved(updated)
            }
        }
    }

    private func reload() async {
        if let slug = brand.slug { await model.load(api, slug: slug) }
    }
}

@MainActor
private final class VideoHolder: ObservableObject {
    let player = LoopPlayer()
}
