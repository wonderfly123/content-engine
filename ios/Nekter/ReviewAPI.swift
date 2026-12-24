import Foundation

/// The review pipeline's routes (app/api/reels).
extension API {
    private struct Cuts: Decodable { let cuts: [ReelCut] }
    private struct Done: Decodable { init(from decoder: Decoder) throws {} }
    private struct Scheduled: Decodable { let pendingText: Bool? }

    func cuts(brandSlug: String) async throws -> [ReelCut] {
        let res: Cuts = try await send("GET", "api/reels", query: ["brand": brandSlug])
        return res.cuts
    }

    /// A short link to a cut's video or picture. `version` only keeps each new file at its own address.
    func reelMediaURL(ref: String, file: String, version: String) async throws -> URL {
        var parts = URLComponents(url: Config.appBase.appendingPathComponent("api/reels/media"), resolvingAgainstBaseURL: false)!
        parts.queryItems = [.init(name: "ref", value: ref), .init(name: "file", value: file), .init(name: "v", value: version)]
        return try await redirect(from: parts.url!, failure: file.hasSuffix(".jpg") ? "That picture could not be opened." : "That video could not be opened.")
    }

    /// Accept from Review and edit, never with a voice-over from the phone. A trim saved earlier goes
    /// back with it, or the server would drop it.
    func accept(_ cut: ReelCut, hook: String) async throws {
        var fields = [("ref", cut.ref), ("voice", "0"), ("hook", hook)]
        if let keep = cut.edits?.keep, !keep.isEmpty, !cut.isPicture {
            fields.append(("edits", String(decoding: try JSONEncoder().encode(keep), as: UTF8.self)))
        }
        let _: Done = try await sendForm("api/reels/accept", fields: fields)
    }

    func requestChanges(ref: String, note: String) async throws {
        let _: Done = try await send("PATCH", "api/reels", body: ["ref": ref, "action": "request_changes", "note": note])
    }

    func saveCaption(ref: String, caption: String) async throws {
        let _: Done = try await send("PATCH", "api/reels", body: ["ref": ref, "action": "save_caption", "caption": caption])
    }

    /// Puts the cut on the calendar. True when it waits for the editor to change the opening text first.
    func scheduleCut(_ body: [String: Any]) async throws -> Bool {
        let res: Scheduled = try await send("POST", "api/reels/schedule", body: body, timeout: 300)
        return res.pendingText == true
    }

    func unscheduleCut(ref: String) async throws {
        let _: Done = try await send("DELETE", "api/reels/schedule", body: ["ref": ref])
    }
}
