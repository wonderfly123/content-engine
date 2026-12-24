import Foundation

/// The calendar's routes (app/api/posts), the same ones the website's Calendar calls.
extension API {
    private struct Envelope<Value: Decodable>: Decodable { let data: Value }
    private struct Posts: Decodable { let posts: [CalendarPost]; let total: Int? }
    private struct One: Decodable {
        struct Post: Decodable { let publishError: String? }
        let post: Post
    }
    private struct Grid: Decodable { let draftThumbs: [String: String]? }
    private struct Moved: Decodable { init(from decoder: Decoder) throws {} }

    /// The posts from `from` on, soonest first.
    func calendarPosts(brandID: String, from: Date, to: Date?) async throws -> [CalendarPost] {
        var query = ["brandId": brandID, "from": from.ISO8601Format(), "status": "queued,published,publishing,failed", "limit": "500"]
        if let to { query["to"] = to.ISO8601Format() }
        let res: Envelope<Posts> = try await send("GET", "api/posts", query: query)
        return res.data.posts
    }

    /// How many posts are still to go out, and when the last one does.
    func scheduledTotal(brandID: String) async throws -> (total: Int, last: Date?) {
        let query = ["brandId": brandID, "from": Date().ISO8601Format(), "status": "queued", "limit": "1", "order": "desc"]
        let res: Envelope<Posts> = try await send("GET", "api/posts", query: query)
        return (res.data.total ?? res.data.posts.count, res.data.posts.first?.date)
    }

    /// Why a post did not go out.
    func publishError(postID: String) async throws -> String? {
        let res: Envelope<One> = try await send("GET", "api/posts/\(postID)")
        return res.data.post.publishError
    }

    /// How one post stands now.
    func postState(_ id: String) async throws -> PostState {
        struct Found: Decodable { let post: PostState }
        let res: Envelope<Found> = try await send("GET", "api/posts/\(id)")
        return res.data.post
    }

    /// The drafts' own pictures, by draft id, for posts with no cut behind them.
    func draftPictures(brandID: String) async throws -> [String: String] {
        let res: Envelope<Grid> = try await send("GET", "api/instagram/grid", query: ["brandId": brandID])
        return res.data.draftThumbs ?? [:]
    }

    /// Takes a queued post off the calendar for good. A Brand admin's; only for a post with no cut behind it.
    func cancelPost(_ id: String) async throws {
        let _: Moved = try await send("DELETE", "api/posts/\(id)")
    }

    /// A new time for a scheduled post. A Brand admin's; the server refuses anyone else.
    func movePost(_ id: String, to date: Date) async throws {
        let _: Moved = try await send("PATCH", "api/posts/\(id)", body: ["scheduledFor": date.ISO8601Format()])
    }
}
