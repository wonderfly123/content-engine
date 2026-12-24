import Foundation

// What the website's Analytics page reads (app/(brand)/analytics), trimmed to what the phone shows.

/// The website's periods (lib/analytics/filters.ts). A custom one is only reachable through a web link.
enum NumbersPeriod: String, CaseIterable {
    case week = "7d", month = "30d", quarter = "90d", all

    var label: String {
        switch self {
        case .week: "7 days"
        case .month: "30 days"
        case .quarter: "90 days"
        case .all: "All time"
        }
    }

    /// What a change is measured against; nil when there is nothing before.
    var before: String? { self == .all ? nil : "previous \(label)" }
}

/// One at a time: their numbers are not comparable, so they are never added together.
enum NumbersChannel: String, CaseIterable {
    case instagram, facebook
    var label: String { self == .instagram ? "Instagram" : "Facebook" }
}

struct NumbersQuery: Equatable {
    let brandID: String
    var channel = NumbersChannel.instagram
    var period = NumbersPeriod.month

    var items: [String: String] {
        ["brandId": brandID, "channel": channel.rawValue, "range": period.rawValue]
    }
}

struct NumbersTopline: Decodable {
    struct Followers: Decodable {
        let total: Int?
        let gained: Int?
        let lost: Int?
        let net: Int?
    }
    struct Current: Decodable {
        let followers: Followers
        let views: Int?
        let sharesPer1kViews: Double?
        let savesPer1kViews: Double?
        let stayedPast3sPct: Double?
    }
    /// The server compares only these two.
    struct Previous: Decodable {
        let views: Int?
        let stayedPast3sPct: Double?
    }
    let current: Current
    let previous: Previous?
    let enabledChannels: [String]?
}

struct NumbersTrends: Decodable {
    struct Views: Decodable { let date: String; let views: Double }
    struct Engagement: Decodable { let date: String; let er: Double }
    struct Followers: Decodable { let date: String; let newFollowers: Double }
    let views: [Views]
    let engagement: [Engagement]
    let newFollowers: [Followers]
    /// When the numbers were last pulled from Instagram or Facebook; nil is never.
    let lastSyncedAt: String?
}

struct NumbersPost: Decodable, Identifiable, Hashable {
    let postId: String
    let channel: String
    let format: String
    let title: String
    let publishedAt: String?
    let thumbnailUrl: String?
    /// Set only when there is no picture, to take a frame from.
    let videoUrl: String?
    let views: Int?
    let reach: Int?
    let avgWatchSec: Double?
    let watchedPct: Double?
    let stayedPast3sPct: Double?
    let vsTypical: Double?
    let isTrial: Bool?
    let likes: Int?
    let comments: Int?
    let shares: Int?
    let saves: Int?
    let engagementRate: Double?

    var id: String { postId }
    var date: Date? { publishedAt.flatMap(serverDate) }
    /// The server sends 0 when there is nothing to divide by, which is not a rate.
    var rate: Double? { (views ?? 0) > 0 || (reach ?? 0) > 0 ? engagementRate : nil }
}

struct NumbersPostDetail: Decodable {
    struct Post: Decodable {
        let channel: String
        let publishedAt: String?
        let externalUrl: String?
    }
    struct Draft: Decodable { let caption: String? }
    let post: Post
    let draft: Draft
    /// Oldest first.
    let snapshots: [PostNumbers]

    var permalink: URL? {
        guard let url = post.externalUrl.flatMap(URL.init(string:)), url.scheme == "https" || url.scheme == "http" else { return nil }
        return url
    }
}

struct PostComment: Decodable, Identifiable {
    let id: String
    let username: String
    let text: String
    let at: String
}

private struct Wrapped<Body: Decodable>: Decodable { let data: Body }

extension API {
    /// `compare`: the website's Organic page asks for it, to say how views and 3-second stays moved.
    func topline(_ query: NumbersQuery) async throws -> NumbersTopline {
        var items = query.items
        if query.period != .all { items["compare"] = "1" }
        let res: Wrapped<NumbersTopline> = try await send("GET", "api/analytics/topline", query: items)
        return res.data
    }

    func trends(_ query: NumbersQuery) async throws -> NumbersTrends {
        let res: Wrapped<NumbersTrends> = try await send("GET", "api/analytics/trends", query: query.items)
        return res.data
    }

    /// Every post of the period at once: the route does not page or sort.
    func numbersPosts(_ query: NumbersQuery) async throws -> [NumbersPost] {
        struct Body: Decodable { let posts: [NumbersPost] }
        let res: Wrapped<Body> = try await send("GET", "api/analytics/posts", query: query.items)
        return res.data.posts
    }

    /// "Refresh now" on the website: the server pulls from the platforms, which can take a minute.
    func refreshNumbers(brandID: String) async throws {
        struct Done: Decodable {}
        let _: Done = try await send("POST", "api/analytics/refresh", body: ["brandId": brandID], timeout: 90)
    }

    func postDetail(_ postID: String) async throws -> NumbersPostDetail {
        let res: Wrapped<NumbersPostDetail> = try await send("GET", "api/analytics/post/\(postID)")
        return res.data
    }

    func comments(_ postID: String) async throws -> [PostComment] {
        struct Body: Decodable { let comments: [PostComment] }
        let res: Wrapped<Body> = try await send("GET", "api/comments/\(postID)")
        return res.data.comments
    }
}
