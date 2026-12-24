import SwiftUI

/// One post: its numbers, caption and comments. Read only.
struct NumbersPostView: View {
    let post: NumbersPost
    let api: API

    @Environment(\.openURL) private var openURL
    @State private var detail: NumbersPostDetail?
    @State private var error: String?
    @State private var comments: [PostComment]?
    @State private var commentsError: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                header
                if let error { NumbersProblem(text: error) { await loadDetail() } }
                if let detail {
                    numbers(detail)
                    if let url = detail.permalink { open(url, channel: detail.post.channel) }
                    caption(detail.draft.caption ?? "")
                } else if error == nil {
                    ProgressView().frame(maxWidth: .infinity)
                }
                commentList
            }
            .padding(16)
        }
        .refreshable { await load() }
        .navigationTitle("Post")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .task { await load() }
    }

    private var header: some View {
        HStack(alignment: .top, spacing: 12) {
            NumbersThumbnail(post: post)
                .frame(width: 90, height: 120)
                .clipShape(RoundedRectangle(cornerRadius: 12))
            VStack(alignment: .leading, spacing: 4) {
                Text(post.title).font(.title3.bold())
                Text(post.date?.formatted(date: .abbreviated, time: .shortened) ?? "—").font(.subheadline)
                Text("\(post.channel.capitalized) · \(post.format.capitalized)").font(.subheadline).foregroundStyle(.secondary)
            }
        }
    }

    private func numbers(_ detail: NumbersPostDetail) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Performance").font(.headline)
            NumberTiles(tiles: (detail.snapshots.last ?? PostNumbers()).tiles)
            // The rest of the post's row on the website's table.
            NumberTiles(tiles: [
                ("Compared with typical", post.typicalText ?? "—"), ("Stayed past 3 sec", post.stayedText),
                ("Average watch", post.watchText), ("Engagement rate", post.rateText),
            ])
        }
    }

    private func open(_ url: URL, channel: String) -> some View {
        Button { openURL(url) } label: {
            Text("Open on \(channel.capitalized)").font(.headline).frame(maxWidth: .infinity, minHeight: 36)
        }
        .buttonStyle(.borderedProminent)
        .tint(.orange)
    }

    private func caption(_ text: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Caption").font(.headline)
            Text(text.isEmpty ? "No caption." : text)
                .font(.subheadline)
                .foregroundStyle(text.isEmpty ? Color.secondary : Color.primary)
                .textSelection(.enabled)
        }
    }

    private var commentList: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Comments").font(.headline)
            if let commentsError {
                NumbersProblem(text: commentsError) { await loadComments() }
            } else if let comments {
                if comments.isEmpty {
                    Text(noComments).font(.subheadline).foregroundStyle(.secondary)
                }
                ForEach(comments.prefix(20)) { comment in
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(alignment: .firstTextBaseline) {
                            Text("@\(comment.username)").font(.subheadline.weight(.semibold))
                            if let at = serverDate(comment.at) {
                                Text(at.formatted(date: .abbreviated, time: .shortened)).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        Text(comment.text).font(.subheadline).textSelection(.enabled)
                    }
                    .accessibilityElement(children: .combine)
                }
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// The server does not send comment words yet, so an empty list under a count must not read as "none".
    private var noComments: String {
        let count = detail?.snapshots.last?.comments ?? post.comments ?? 0
        return count > 0 ? "The comments can't be shown here yet. Open the post to read them." : "No comments yet."
    }

    private func load() async {
        async let first: Void = loadDetail()
        async let second: Void = loadComments()
        _ = await (first, second)
    }

    private func loadDetail() async {
        do {
            detail = try await api.postDetail(post.postId)
            error = nil
        } catch {
            if !Task.isCancelled { self.error = error.localizedDescription }
        }
    }

    private func loadComments() async {
        do {
            comments = try await api.comments(post.postId)
            commentsError = nil
        } catch {
            if !Task.isCancelled { commentsError = error.localizedDescription }
        }
    }
}
