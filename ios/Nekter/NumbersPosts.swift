import SwiftUI

/// The website's sortable columns (components/analytics/post-table.tsx).
private enum PostSort: String, CaseIterable {
    case published = "Date posted", views = "Views", vsTypical = "Compared with typical", stayed = "Stayed past 3 sec"
    case watch = "Average watch", likes = "Likes", comments = "Comments", shares = "Shares"
    case engagement = "Engagement rate", saves = "Saves", title = "Title"

    func number(_ post: NumbersPost) -> Double? {
        switch self {
        case .published: post.date?.timeIntervalSince1970
        case .views: post.views.map(Double.init)
        case .vsTypical: post.vsTypical
        case .stayed: post.stayedPast3sPct
        case .watch: post.avgWatchSec
        case .likes: post.likes.map(Double.init)
        case .comments: post.comments.map(Double.init)
        case .shares: post.shares.map(Double.init)
        case .engagement: post.rate
        case .saves: post.saves.map(Double.init)
        case .title: nil
        }
    }

    func order(high: Bool) -> String {
        switch self {
        case .published: high ? "Newest first" : "Oldest first"
        case .title: high ? "Z to A" : "A to Z"
        default: high ? "Highest first" : "Lowest first"
        }
    }
}

/// The period's posts, sorted here as the website sorts them in the browser.
struct NumbersPosts: View {
    let posts: [NumbersPost]
    @State private var sort = PostSort.published
    @State private var high = true

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Posts").font(.headline)
            if posts.isEmpty {
                Text("No posts in this period.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 32)
            } else {
                sortMenu
                LazyVStack(spacing: 8) {
                    ForEach(sorted) { post in
                        NavigationLink(value: post) { NumbersPostRow(post: post, extra: extra(post)) }
                            .buttonStyle(.plain)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var sortMenu: some View {
        Menu {
            Picker("Sort by", selection: $sort) {
                ForEach(PostSort.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }
            Picker("Order", selection: $high) {
                Text(sort.order(high: true)).tag(true)
                Text(sort.order(high: false)).tag(false)
            }
        } label: {
            Label("Sort: \(sort.rawValue), \(sort.order(high: high).lowercased())", systemImage: "arrow.up.arrow.down")
                .font(.footnote)
        }
    }

    /// A post without the number goes last either way.
    private var sorted: [NumbersPost] {
        posts.sorted { a, b in
            if sort == .title {
                let order = a.title.localizedCaseInsensitiveCompare(b.title)
                return order == (high ? .orderedDescending : .orderedAscending)
            }
            switch (sort.number(a), sort.number(b)) {
            case let (x?, y?): return high ? x > y : x < y
            case (_?, nil): return true
            default: return false
            }
        }
    }

    /// The number sorted by, when the row does not already show it.
    private func extra(_ post: NumbersPost) -> String? {
        let value: String? = switch sort {
        case .published, .title, .views, .likes, .comments: nil
        case .vsTypical: post.typicalText ?? "—"
        case .stayed: post.stayedText
        case .watch: post.watchText
        case .shares: post.shares?.formatted() ?? "—"
        case .engagement: post.rateText
        case .saves: post.saves?.formatted() ?? "—"
        }
        return value.map { "\(sort.rawValue): \($0)" }
    }
}

extension NumbersPost {
    /// How many times the usual views; a trial Reel with too few to compare with says so.
    var typicalText: String? {
        if let vsTypical { return "\(vsTypical.formatted(.number.precision(.fractionLength(vsTypical >= 10 ? 0 : 1))))x" }
        return isTrial == true ? "trial" : nil
    }
    var stayedText: String { stayedPast3sPct.map { "\(Int($0.rounded()))%" } ?? "—" }
    var watchText: String {
        guard let avgWatchSec else { return "—" }
        let seconds = "\(avgWatchSec.formatted(.number.precision(.fractionLength(1))))s"
        return watchedPct.map { "\(Int($0.rounded()))% · \(seconds)" } ?? seconds
    }
    var rateText: String { rate.map { $0.formatted(.percent.precision(.fractionLength(1))) } ?? "—" }
}

private struct NumbersPostRow: View {
    let post: NumbersPost
    let extra: String?

    var body: some View {
        HStack(spacing: 12) {
            NumbersThumbnail(post: post)
                .frame(width: 54, height: 72)
                .clipShape(RoundedRectangle(cornerRadius: 8))
            VStack(alignment: .leading, spacing: 4) {
                Text(post.title).font(.subheadline.weight(.medium)).lineLimit(2).multilineTextAlignment(.leading)
                Text([post.date?.formatted(date: .abbreviated, time: .omitted) ?? "—", post.format.capitalized, post.isTrial == true ? "Trial" : nil].compactMap { $0 }.joined(separator: " · "))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Text("\(count(post.views)) views · \(count(post.likes)) likes · \(count(post.comments)) comments")
                    .font(.caption.monospacedDigit())
                if let extra { Text(extra).font(.caption.monospacedDigit()).foregroundStyle(.orange) }
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary).accessibilityHidden(true)
        }
        .padding(8)
        .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private func count(_ number: Int?) -> String { number?.formatted() ?? "—" }
}

/// The post's picture, or a frame of its video when it has no picture.
struct NumbersThumbnail: View {
    let post: NumbersPost
    @State private var image: UIImage?
    @State private var failed = false

    var body: some View {
        Color.black
            .overlay {
                if let image {
                    Image(uiImage: image).resizable().scaledToFill()
                } else if failed || (post.thumbnailUrl == nil && post.videoUrl == nil) {
                    Image(systemName: "photo").foregroundStyle(.gray)
                } else {
                    ProgressView().tint(.white)
                }
            }
            .clipped()
            .accessibilityHidden(true)
            .task(id: post.postId) { await load() }
    }

    private func load() async {
        let key = "numbers-\(post.postId)"
        if let cached = PosterCache.shared.image(key) { image = cached; return }
        failed = false
        do {
            let made: UIImage
            if let url = post.thumbnailUrl.flatMap(URL.init(string:)) {
                made = try await PosterCache.picture(from: url, side: 640)
            } else if let url = post.videoUrl.flatMap(URL.init(string:)) {
                made = try await PosterCache.frame(of: url, at: 1, exact: false)
            } else {
                return
            }
            PosterCache.shared.keep(made, key)
            image = made
        } catch {
            if !Task.isCancelled { failed = true }
        }
    }
}
