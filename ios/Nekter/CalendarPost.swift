import Foundation

// One post on the calendar (GET /api/posts) and how it reads, as lib/calendar/post-view.ts has it.

struct CalendarPost: Decodable, Identifiable, Hashable {
    let id: String
    let draftId: String
    let channel: String
    /// queued, publishing, published or failed.
    let status: String
    let scheduledFor: String
    let format: String?
    let externalUrl: String?
    let caption: String?
    let metaJson: Meta?

    /// The draft's settings the calendar reads. Anything of another shape is left out.
    struct Meta: Decodable, Hashable {
        var title: String?
        var trialReel = false
        /// The trial Reel is one Instagram moves to everyone by itself.
        var trialAuto = false
        var reelsOnly = false
        var collaborators: [String] = []
        var userTags: [String] = []

        private enum Key: String, CodingKey { case title, trialReel, reelsOnly, collaborators, userTags }

        init(from decoder: Decoder) throws {
            guard let box = try? decoder.container(keyedBy: Key.self) else { return }
            title = try? box.decode(String.self, forKey: .title)
            if let flag = try? box.decode(Bool.self, forKey: .trialReel) { trialReel = flag }
            else if let text = try? box.decode(String.self, forKey: .trialReel) {
                trialReel = !text.isEmpty
                trialAuto = text == "auto"
            }
            reelsOnly = (try? box.decode(Bool.self, forKey: .reelsOnly)) ?? false
            collaborators = (try? box.decode([String].self, forKey: .collaborators)) ?? []
            userTags = (try? box.decode([String].self, forKey: .userTags)) ?? []
        }
    }

    var date: Date { serverDate(scheduledFor) ?? .distantPast }
    var queued: Bool { status == "queued" }
    var permalink: URL? { externalUrl.flatMap(URL.init(string:)) }

    /// The words for a status worth showing. An ordinary scheduled post gets none.
    var statusLabel: String? {
        switch status {
        case "failed": return "Failed"
        case "publishing": return "Publishing now"
        case "published": return "Published"
        default: return nil
        }
    }

    /// The cut's title, else the draft's, else the start of the caption, else what it is.
    func name(_ cut: ReelCut?) -> String {
        for title in [cut?.title, metaJson?.title] {
            if let title = title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty { return title }
        }
        let line = (cut?.caption ?? caption ?? "").trimmingCharacters(in: .whitespacesAndNewlines).split(separator: "\n").first ?? ""
        let words = line.split(whereSeparator: \.isWhitespace)
        if !words.isEmpty { return words.prefix(6).joined(separator: " ") + (words.count > 6 ? "…" : "") }
        switch destination(cut) {
        case .story: return "Story"
        case .trial: return "Trial Reel"
        case .carousel, .picture: return "Picture post"
        case .grid, .reelsOnly: return "Reel"
        }
    }

    /// The cut's caption when there is one (it is what goes out), else the draft's.
    func captionText(_ cut: ReelCut?) -> String {
        (cut?.caption ?? caption ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    func collaborators(_ cut: ReelCut?) -> [String] {
        let fromCut = cut?.approval?.collaborators ?? cut?.collaborators ?? []
        return fromCut.isEmpty ? metaJson?.collaborators ?? [] : fromCut
    }

    func tags(_ cut: ReelCut?) -> [String] {
        let fromCut = cut?.approval?.userTags ?? cut?.userTags ?? []
        return fromCut.isEmpty ? metaJson?.userTags ?? [] : fromCut
    }
}

/// The parts of one post (GET /api/posts/[id]) a cut's screen reads.
struct PostState: Decodable {
    /// queued, publishing, published or failed.
    let status: String
    var scheduledFor: String
    let externalUrl: String?
    let publishError: String?

    var date: Date? { serverDate(scheduledFor) }
    var permalink: URL? { externalUrl.flatMap(URL.init(string:)) }
}

/// One thing on a day: a post, or a cut in Final review with a planned date that is not scheduled yet.
enum CalendarEntry: Identifiable {
    case post(CalendarPost, ReelCut?)
    case planned(ReelCut, Date)

    var id: String {
        switch self {
        case .post(let post, _): return post.id
        case .planned(let cut, _): return "plan-\(cut.ref)"
        }
    }

    var date: Date {
        switch self {
        case .post(let post, _): return post.date
        case .planned(_, let date): return date
        }
    }
}

extension ReelCut {
    /// The planned moment, in this phone's time.
    var plannedAt: Date? {
        stage == "final_review" ? planTime : nil
    }
}
