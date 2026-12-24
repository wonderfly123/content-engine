import Foundation

// Light edits a reviewer makes on a cut: trim the start and end, and cut sections out. The same rules as
// the website (lib/reels/edits.ts). All times are seconds into the video.

typealias KeptRange = ReelCut.Edits.Range

/// What the trim screen edits: a start, an end (nil for the video's own end) and the sections cut out.
struct TrimState: Equatable {
    var start = 0.0
    var end: Double?
    var removed: [KeptRange] = []

    /// Shortest piece worth keeping or cutting.
    static let shortest = 0.1

    init() {}

    init(keep: [KeptRange]) {
        guard let first = keep.first, let last = keep.last else { return }
        start = first.from
        end = last.to
        removed = zip(keep, keep.dropFirst()).map { KeptRange(from: $0.to, to: $1.from) }
    }

    /// The parts of the video that remain, in order.
    func kept(_ duration: Double) -> [KeptRange] {
        func clamp(_ n: Double, _ low: Double, _ high: Double) -> Double { min(max(n, low), high) }
        func round2(_ n: Double) -> Double { (n * 100).rounded() / 100 }
        let first = clamp(start, 0, duration)
        let last = clamp(end ?? duration, first, duration)
        let cuts = removed
            .map { KeptRange(from: clamp(min($0.from, $0.to), first, last), to: clamp(max($0.from, $0.to), first, last)) }
            .filter { $0.to > $0.from }
            .sorted { $0.from < $1.from }
        var keep: [KeptRange] = []
        var at = first
        for cut in cuts {
            if cut.from - at >= Self.shortest { keep.append(KeptRange(from: round2(at), to: round2(cut.from))) }
            at = max(at, cut.to)
        }
        if last - at >= Self.shortest { keep.append(KeptRange(from: round2(at), to: round2(last))) }
        return keep
    }
}

extension [KeptRange] {
    var seconds: Double { reduce(0) { $0 + $1.to - $1.from } }

    /// False when what is kept is simply the whole video.
    func isTrim(of duration: Double) -> Bool {
        !(count == 1 && self[0].from < TrimState.shortest && duration - self[0].to < TrimState.shortest)
    }
}

/// A trim saved on this phone until the cut is accepted: the server takes it only with Accept.
enum TrimStore {
    private static func key(_ cut: ReelCut) -> String { "trim.\(cut.ref).\(cut.version ?? 1)" }

    /// The trim saved here, else the one the server holds. Empty for no trim.
    static func keep(_ cut: ReelCut) -> [KeptRange] {
        if let data = UserDefaults.standard.data(forKey: key(cut)), let keep = try? JSONDecoder().decode([KeptRange].self, from: data) { return keep }
        return cut.edits?.keep ?? []
    }

    static func save(_ keep: [KeptRange], for cut: ReelCut) {
        UserDefaults.standard.set(try? JSONEncoder().encode(keep), forKey: key(cut))
    }

    static func forget(_ cut: ReelCut) {
        UserDefaults.standard.removeObject(forKey: key(cut))
    }
}
