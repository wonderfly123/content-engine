import Foundation

// Editing a cut clip by clip: the same rules as the website (lib/reels/clips.ts). The edit stays on this phone until
// the cut is accepted.

extension CutClip {
    /// Shortest a clip may be on screen, in seconds.
    static let shortest = 0.2
    /// The most clips, and the longest cut, the server takes.
    static let mostClips = 200
    static let longestCut = 180.0

    private static func round3(_ n: Double) -> Double { (n * 1000).rounded() / 1000 }

    /// How far into its footage the clip may reach.
    var reach: Double { Swift.max(max ?? 0, `in` + dur) }
    /// Seconds on screen in the finished video, which is made of whole frames, 30 a second.
    var shown: Double { Swift.max(1, (length * 30).rounded()) / 30 }
    /// What can still be added at the start and at the end, in seconds on screen.
    var spareBefore: Double { `in` / speed }
    var spareAfter: Double { (reach - `in` - dur) / speed }

    /// The least of its footage a clip can use. One that is already shorter stays as it is.
    private var least: Double { Swift.min(Self.shortest * speed, dur) }

    /// Moves the start by seconds on screen: more cuts from the start, less brings back earlier footage.
    func movingStart(by seconds: Double) -> CutClip {
        let shift = Swift.min(Swift.max(seconds * speed, -`in`), dur - least)
        var clip = self
        clip.in = Self.round3(`in` + shift)
        clip.dur = Self.round3(dur - shift)
        return clip
    }

    /// Moves the end by seconds on screen: more brings in later footage, less cuts from the end.
    func movingEnd(by seconds: Double) -> CutClip {
        var clip = self
        clip.dur = Self.round3(Swift.min(Swift.max(dur + seconds * speed, least), reach - `in`))
        return clip
    }

    /// The clip in two, `seconds` on screen from its start. Nil too close to an edge.
    func split(at seconds: Double) -> (CutClip, CutClip)? {
        guard seconds >= Self.shortest, length - seconds >= Self.shortest else { return nil }
        let used = Self.round3(seconds * speed)
        var first = self, second = self
        first.dur = used
        second.in = Self.round3(`in` + used)
        second.dur = Self.round3(dur - used)
        return (first, second)
    }

    /// The clip as the website sends it (clip-editor.tsx saveClips).
    var body: [String: Any] {
        var out: [String: Any] = ["file": file, "in": `in`, "dur": dur, "speed": speed]
        if let cropX { out["cropX"] = cropX }
        if sound == true { out["sound"] = true }
        return out
    }

    func sameShot(as other: CutClip) -> Bool {
        file == other.file && `in` == other.in && dur == other.dur && speed == other.speed && cropX == other.cropX && (sound == true) == (other.sound == true)
    }
}

extension [CutClip] {
    var shown: Double { reduce(0) { $0 + $1.shown } }

    /// Where each clip sits in the edit as it plays, to the frame.
    var shownSpans: [ClipSpan] {
        var start = 0.0
        return enumerated().map { index, clip in
            defer { start += clip.shown }
            return ClipSpan(clip: index + 1, from: start, to: start + clip.shown)
        }
    }

    func sameShots(as other: [CutClip]) -> Bool {
        count == other.count && zip(self, other).allSatisfy { $0.sameShot(as: $1) }
    }
}

/// A clip in the editor: the id stays with it while it moves and changes.
struct EditedClip: Identifiable, Equatable {
    var id = UUID()
    var clip: CutClip
}

/// The editor's clips, with undo and redo.
struct ClipHistory {
    private(set) var clips: [EditedClip]
    private var past: [[EditedClip]] = []
    private var future: [[EditedClip]] = []

    init(_ clips: [CutClip]) { self.clips = clips.map { EditedClip(clip: $0) } }

    var canUndo: Bool { !past.isEmpty }
    var canRedo: Bool { !future.isEmpty }

    mutating func change(to next: [EditedClip]) {
        guard next != clips else { return }
        past = (past + [clips]).suffix(100)
        future = []
        clips = next
    }

    mutating func undo() {
        guard let last = past.popLast() else { return }
        future.append(clips)
        clips = last
    }

    mutating func redo() {
        guard let next = future.popLast() else { return }
        past.append(clips)
        clips = next
    }
}

/// An edit of the clips saved on this phone until the cut is accepted. A new version of the video has clips of its own,
/// so an edit made on an older one is not used.
enum ClipEditStore {
    private static func key(_ cut: ReelCut) -> String { "clips.\(cut.ref).\(cut.version ?? 1)" }

    static func clips(_ cut: ReelCut) -> [CutClip]? {
        guard let data = UserDefaults.standard.data(forKey: key(cut)) else { return nil }
        return try? JSONDecoder().decode([CutClip].self, from: data)
    }

    static func save(_ clips: [CutClip]?, for cut: ReelCut) {
        guard let clips else { return UserDefaults.standard.removeObject(forKey: key(cut)) }
        UserDefaults.standard.set(try? JSONEncoder().encode(clips), forKey: key(cut))
    }
}

/// What the clips route answers. `footage` says which library videos can be played yet.
struct ClipList: Decodable {
    struct Footage: Decodable { let id: String; let ready: Bool }
    let clips: [CutClip]
    let footage: [Footage]?
    let problem: String?
}

extension API {
    func clipList(ref: String) async throws -> ClipList {
        try await send("GET", "api/reels/clips", query: ["ref": ref])
    }

    /// The website's Save in Edit clips: the whole new list. The server starts making the new video and answers at once.
    func saveClips(ref: String, clips: [CutClip]) async throws {
        struct Done: Decodable { init(from decoder: Decoder) throws {} }
        let _: Done = try await send("POST", "api/reels/clips", body: ["ref": ref, "clips": clips.map(\.body)], timeout: 600)
    }
}
