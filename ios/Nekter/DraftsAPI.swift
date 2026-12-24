import Foundation

/// A post written from a brief that is not a cut (the website's Drafts page), trimmed to what the screens show.
struct Draft: Decodable, Identifiable, Hashable {
    struct Meta: Decodable, Hashable { let title: String? }
    struct Script: Decodable, Hashable {
        struct Shot: Decodable, Hashable {
            let index: Int
            let durationSec: Double?
            let onScreenText: String?
            let bRollNotes: String?
        }
        let shots: [Shot]?
    }
    struct Slide: Decodable, Hashable {
        let index: Int
        let copy: String?
    }

    let id: String
    let channel: String
    let format: String
    let caption: String
    let body: String?
    /// pending_review and edited wait for approval; the rest have moved on.
    let status: String
    let metaJson: Meta?
    let scriptJson: Script?
    let slideJson: [Slide]?
    let imagePrompts: [String]?

    var waiting: Bool { status == "pending_review" || status == "edited" }

    var title: String {
        if let title = metaJson?.title, !title.isEmpty { return title }
        return caption.isEmpty ? "Draft" : String(caption.prefix(60))
    }

    /// "Instagram · Carousel".
    var kindLine: String { "\(channel.capitalized) · \(format.capitalized)" }
}

/// A picture or video attached to a draft.
struct DraftAttachment: Decodable, Hashable {
    let assetId: String
    let slotIndex: Int
}

extension API {
    func drafts(brandID: String) async throws -> [Draft] {
        struct Found: Decodable { let drafts: [Draft] }
        let res: Found = try await send("GET", "api/drafts", query: ["brandId": brandID])
        return res.drafts
    }

    func draftAttachments(_ id: String) async throws -> [DraftAttachment] {
        struct Found: Decodable { let assets: [DraftAttachment] }
        let res: Found = try await send("GET", "api/drafts/\(id)")
        return res.assets.sorted { $0.slotIndex < $1.slotIndex }
    }

    /// A Brand admin's; the server refuses anyone else.
    func approveDraft(_ id: String) async throws {
        struct Done: Decodable {}
        let _: Done = try await send("POST", "api/drafts/\(id)/approve")
    }

    /// Final: a rejected draft does not come back. The reason is required, at most 500 characters.
    func rejectDraft(_ id: String, reason: String) async throws {
        struct Done: Decodable {}
        let _: Done = try await send("POST", "api/drafts/\(id)/reject", body: ["reason": reason])
    }
}
