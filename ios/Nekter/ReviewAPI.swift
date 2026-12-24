import Foundation

/// The review pipeline's routes (app/api/reels).
extension API {
    private struct Cuts: Decodable { let cuts: [ReelCut] }
    private struct Done: Decodable { init(from decoder: Decoder) throws {} }
    private struct Scheduled: Decodable { let pendingText: Bool? }
    private struct Edited: Decodable { let cut: ReelCut }

    func cuts(brandSlug: String) async throws -> [ReelCut] {
        let res: Cuts = try await send("GET", "api/reels", query: ["brand": brandSlug])
        return res.cuts
    }

    /// A short link to a cut's video or picture. `version` only keeps each new file at its own address.
    func reelMediaURL(ref: String, file: String, version: String, download: Bool = false) async throws -> URL {
        var parts = URLComponents(url: Config.appBase.appendingPathComponent("api/reels/media"), resolvingAgainstBaseURL: false)!
        parts.queryItems = [.init(name: "ref", value: ref), .init(name: "file", value: file), .init(name: "v", value: version)]
        // A download link carries the file's name.
        if download { parts.queryItems?.append(.init(name: "download", value: "1")) }
        return try await redirect(from: parts.url!, failure: file.hasSuffix(".jpg") || file == "cover-photo" ? "That picture could not be opened." : "That video could not be opened.")
    }

    /// Accept from Review and edit, with the reviewer's take or with no voice-over. The trim goes with it
    /// (empty for none), or the server would drop one saved earlier. As on the website: a cut whose files are on the
    /// server gets the take in the form; any other sends it to storage first. `uploaded` runs between.
    /// `clips` is an edit of the clip list, saved just before the accept with the website's own request; `clipsSaved` runs
    /// once the server has it. The accept does not wait for the new video: the server finishes it in the background.
    func accept(_ cut: ReelCut, hook: String, keep: [KeptRange], recording: Data? = nil, clips: [CutClip]? = nil, uploaded: @MainActor () -> Void = {}, clipsSaved: @MainActor () -> Void = {}) async throws {
        var fields = [("ref", cut.ref), ("voice", recording == nil ? "0" : "1"), ("hook", hook)]
        if !keep.isEmpty, !cut.isPicture {
            fields.append(("edits", String(decoding: try JSONEncoder().encode(keep), as: UTF8.self)))
        }
        var audio: FormFile?
        if let recording {
            if cut.local == true {
                audio = FormFile(name: "audio", filename: "voiceover.m4a", type: Self.voiceContentType, data: recording)
            } else {
                try await uploadVoice(ref: cut.ref, recording: recording)
            }
            await uploaded()
        }
        if let clips {
            try await saveClips(ref: cut.ref, clips: clips)
            await clipsSaved()
        }
        let _: Done = try await sendForm("api/reels/accept", fields: fields, file: audio)
    }

    /// Sends a cut back with a note on the whole of it, notes pinned to its clips, or both.
    func requestChanges(ref: String, note: String, clipNotes: [PinnedNote] = []) async throws {
        var body: [String: Any] = ["ref": ref, "action": "request_changes", "note": note]
        if !clipNotes.isEmpty { body["clipNotes"] = clipNotes.map(\.body) }
        let _: Done = try await send("PATCH", "api/reels", body: body)
    }

    /// A moment in the video as its cover. It takes off a library photo cover.
    func saveCover(ref: String, at seconds: Double) async throws {
        let _: Done = try await send("PATCH", "api/reels", body: ["ref": ref, "action": "save_cover", "coverAt": seconds])
    }

    /// Final review's choices kept without scheduling ("Save for later").
    func saveChoices(_ choices: [String: Any]) async throws {
        var body = choices
        body["action"] = "save_choices"
        let _: Done = try await send("PATCH", "api/reels", body: body)
    }

    func saveCaption(ref: String, caption: String) async throws {
        let _: Done = try await send("PATCH", "api/reels", body: ["ref": ref, "action": "save_caption", "caption": caption])
    }

    /// Puts the cut on the calendar. True when it waits for the editor to change the opening text first.
    func scheduleCut(_ body: [String: Any]) async throws -> Bool {
        let res: Scheduled = try await send("POST", "api/reels/schedule", body: body, timeout: 300)
        return res.pendingText == true
    }

    /// Changes a cut that stays on the calendar: only the fields sent change, and lists replace. A Brand admin's.
    func editScheduled(ref: String, changes: [String: Any]) async throws -> ReelCut {
        var body = changes
        body["ref"] = ref
        let res: Edited = try await send("PATCH", "api/reels/schedule", body: body, timeout: 300)
        return res.cut
    }

    func unscheduleCut(ref: String) async throws {
        let _: Done = try await send("DELETE", "api/reels/schedule", body: ["ref": ref])
    }
}
