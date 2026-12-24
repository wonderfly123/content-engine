import Foundation

/// One video or photo of the brand's library, as the list and detail routes send it (the website's Assets page).
struct LibraryItem: Decodable, Identifiable, Hashable {
    let id: String
    let kind: String
    let label: String?
    let tags: [String]?
    /// A link to the original that works for a few hours.
    let storageUrl: String
    let thumbnailUrl: String?
    /// Only from the detail route: a JPEG for a photo the screen may not be able to show as it is.
    let previewUrl: String?
    let durationSec: Double?
    let description: String?
    let eventName: String?
    let createdAt: String?
    let capturedAt: String?

    var isVideo: Bool { kind == "video" }
    var plays: Bool { kind == "video" || kind == "audio" }
    var name: String { [label, eventName].compactMap { $0 }.first { !$0.isEmpty } ?? "Untitled" }
    var length: String? { durationSec.map { clockTime($0) } }
    var kindName: String {
        switch kind {
        case "video": "Video"
        case "audio": "Sound"
        case "logo": "Logo"
        case "graphic": "Graphic"
        default: "Photo"
        }
    }
}

/// What the Library tab is asking for. A change of any of it loads again.
struct LibraryQuery: Hashable {
    enum Kind: String, CaseIterable {
        case all = "All", videos = "Videos", photos = "Photos"
        var value: String? {
            switch self {
            case .all: nil
            case .videos: "video"
            case .photos: "image"
            }
        }
    }

    var brandID: String
    var kind: Kind
    var search: String
}

struct LibraryList: Decodable {
    let assets: [LibraryItem]
    let total: Int
    let hasMore: Bool
}

/// Which fingerprints the brand already has, or deleted before.
struct LibraryMatches: Decodable {
    struct Found: Decodable { let md5: String; let title: String? }
    let found: [Found]
    let deleted: [String]
}

extension API {
    /// Newest first, which is the server's own order.
    func library(_ query: LibraryQuery, offset: Int, limit: Int) async throws -> LibraryList {
        var params = ["brandId": query.brandID, "archived": "false", "limit": "\(limit)", "offset": "\(offset)"]
        if let kind = query.kind.value { params["kind"] = kind }
        if !query.search.isEmpty { params["search"] = query.search }
        return try await send("GET", "api/assets", query: params)
    }

    func libraryItem(_ id: String) async throws -> LibraryItem {
        struct Detail: Decodable { let asset: LibraryItem }
        let res: Detail = try await send("GET", "api/assets/\(id)")
        return res.asset
    }

    func libraryMatches(brandID: String, md5: String) async throws -> LibraryMatches {
        try await send("POST", "api/assets/uploads/check", body: ["brandId": brandID, "md5s": [md5]])
    }

    /// Files that never made it in, sent once per batch, as the website's uploader does.
    func reportFailedUploads(brandID: String, files: [[String: Any]]) async throws {
        struct Done: Decodable {}
        let _: Done = try await send("POST", "api/assets/uploads/report", body: ["brandId": brandID, "files": files])
    }
}
