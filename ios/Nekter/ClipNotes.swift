import Foundation

// Notes pinned to clips when a cut is sent back (lib/reels/clip-notes.ts, components/reels/clip-notes.tsx).

/// One shot of the cut's clip list: which part of its footage it uses, and how fast.
struct CutClip: Codable, Hashable {
    /// The library video it is cut from.
    let file: String
    /// Where the shot starts in its footage, and how much of it is used, in seconds.
    var `in`: Double
    var dur: Double
    let speed: Double
    let cropX: Double?
    /// The shot keeps its own sound (someone talking).
    let sound: Bool?
    /// How long the footage is.
    var max: Double?
    /// The footage's name in the library.
    let label: String?
    /// Length on the cut's timeline.
    var length: Double { dur / speed }
}

/// Where a clip sits in the cut, in seconds.
struct ClipSpan: Identifiable {
    /// Counting from 1.
    let clip: Int
    let from: Double
    let to: Double
    var id: Int { clip }
    /// Just inside the clip, so the frame shown is its own.
    var start: Double { from + 0.01 }
}

extension [CutClip] {
    var spans: [ClipSpan] {
        var start = 0.0
        return enumerated().map { index, shot in
            defer { start += shot.length }
            return ClipSpan(clip: index + 1, from: start, to: start + shot.length)
        }
    }
}

extension [ClipSpan] {
    /// The clip on screen at `time`; past the end, the last one.
    func clip(at time: Double) -> ClipSpan? { first { time < $0.to } ?? last }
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

    /// The note on a clip.
    init(on span: ClipSpan) {
        clip = span.clip
        from = span.from
        to = span.to
    }

    /// The server counts length the way JavaScript does.
    static func limited(_ text: String) -> String {
        var out = text
        while out.utf16.count > longest { out.removeLast() }
        return out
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
        try await clipList(ref: ref).clips
    }
}
