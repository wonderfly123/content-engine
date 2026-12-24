import SwiftUI

/// The latest numbers of a posted video, as the website's post page shows them
/// (components/analytics/post-drilldown.tsx). A number not in yet is a dash.
struct PostNumbers: Decodable {
    var reach: Int?
    var impressions: Int?
    var likes: Int?
    var comments: Int?
    var shares: Int?
    var saves: Int?
    var videoViews: Int?
    var watchTimeSec: Int?
    var profileVisits: Int?
    var followsFromPost: Int?

    var tiles: [(label: String, value: String)] {
        func text(_ number: Int?) -> String { number.map { $0.formatted() } ?? "—" }
        return [
            ("Reach", text(reach)), ("Impressions", text(impressions)), ("Likes", text(likes)),
            ("Comments", text(comments)), ("Shares", text(shares)), ("Saves", text(saves)),
            ("Video views", text(videoViews)), ("Total watch time", watchTime),
            ("Profile visits", text(profileVisits)), ("Follows from post", text(followsFromPost)),
        ]
    }

    /// "1h 51m", "4m 12s" or "38s": every view added together.
    private var watchTime: String {
        guard let s = watchTimeSec else { return "—" }
        let (hours, minutes) = (s / 3600, s % 3600 / 60)
        if hours > 0 { return "\(hours.formatted())h \(minutes)m" }
        return minutes > 0 ? "\(minutes)m \(s % 60)s" : "\(s)s"
    }
}

extension API {
    /// The newest snapshot; empty when none has been taken.
    func postNumbers(_ postID: String) async throws -> PostNumbers {
        struct Page: Decodable {
            struct Body: Decodable { let snapshots: [PostNumbers] }
            let data: Body
        }
        // The server lists them oldest first.
        let page: Page = try await send("GET", "api/analytics/post/\(postID)")
        return page.data.snapshots.last ?? PostNumbers()
    }
}

/// "Performance": a small grid of a posted video's numbers, read once when the screen opens.
struct PostedNumbers: View {
    let postID: String
    let api: API

    @State private var numbers: PostNumbers?
    @State private var failed = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Performance").font(.headline)
            if failed {
                Text("The numbers could not be loaded.").font(.footnote).foregroundStyle(.red)
            } else if let numbers {
                NumberTiles(tiles: numbers.tiles)
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task(id: postID) {
            do {
                numbers = try await api.postNumbers(postID)
                failed = false
            } catch {
                if !Task.isCancelled && numbers == nil { failed = true }
            }
        }
    }
}

/// Small rounded tiles of a post's numbers, three across.
struct NumberTiles: View {
    let tiles: [(label: String, value: String)]

    var body: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 3), spacing: 8) {
            ForEach(tiles, id: \.label) { tile in
                VStack(alignment: .leading, spacing: 2) {
                    Text(tile.label).font(.caption2).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.8)
                    Text(tile.value).font(.headline.monospacedDigit()).lineLimit(1).minimumScaleFactor(0.7)
                }
                .padding(8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(.quaternary, in: RoundedRectangle(cornerRadius: 8))
                .accessibilityElement(children: .combine)
            }
        }
    }
}
