import Foundation

// Notes pinned to clips when a cut is sent back (lib/reels/clip-notes.ts, components/reels/clip-notes.tsx).

/// One shot of the cut's clip list: how much of its source it uses, and how fast.
struct CutClip: Decodable {
    let dur: Double
    let speed: Double
    /// Length on the cut's timeline.
    var length: Double { dur / speed }
}

/// A note not sent yet, on a whole clip.
struct PinnedNote: Identifiable {
    static let most = 50
    static let longest = 500

    let id = UUID()
    /// Counting from 1.
    let clip: Int
    /// The clip's section, in seconds into the cut.
    let from: Double
    let to: Double
    var text = ""

    /// The note on the clip that is on screen at `time`; past the end, the last one.
    init?(at time: Double, in clips: [CutClip]) {
        var start = 0.0
        for (index, shot) in clips.enumerated() {
            if time < start + shot.length || index == clips.count - 1 {
                clip = index + 1
                from = start
                to = start + shot.length
                return
            }
            start += shot.length
        }
        return nil
    }

    var label: String { "Clip \(clip) · \(clockTime(from)) to \(clockTime(to))" }
    var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    var body: [String: Any] { ["clip": clip, "from": from, "to": to, "text": trimmed] }
}

extension ReelCut {
    /// Where the website offers clip notes: a video with its clip list, and in Final review only one with no trim.
    var takesClipNotes: Bool {
        !isPicture && clips == true && (inFirstReview || (stage == "final_review" && edits == nil))
    }
}

extension ReelCut.ClipNote {
    /// "Clip 3 · 0:07 to 0:10", as much of it as the server sent.
    var label: String? {
        guard let clip else { return nil }
        guard let at, let until else { return "Clip \(clip)" }
        return "Clip \(clip) · \(clockTime(at)) to \(clockTime(until))"
    }
}

extension API {
    func cutClips(ref: String) async throws -> [CutClip] {
        struct List: Decodable { let clips: [CutClip] }
        let res: List = try await send("GET", "api/reels/clips", query: ["ref": ref])
        return res.clips
    }
}
