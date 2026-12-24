import Foundation

// One cut in the review pipeline, trimmed to what the screens use. Everything the server does not
// promise is optional, so a new or missing field never breaks the list.

struct ReelCut: Decodable, Identifiable, Hashable {
    struct ClipNote: Decodable, Hashable {
        let clip: Int?
        let text: String?
        /// The section of the cut it is about, in seconds.
        let at: Double?
        let until: Double?
    }
    struct Plan: Decodable, Hashable {
        let date: String?
        let time: String?
        let mode: String?
        let collaborators: [String]?
        let userTags: [String]?
    }
    struct Approval: Decodable, Hashable { let collaborators: [String]?; let userTags: [String]? }
    struct Edits: Decodable, Hashable {
        struct Range: Codable, Hashable { let from: Double; let to: Double }
        let keep: [Range]?
    }
    struct Size: Decodable, Hashable { let width: Double; let height: Double }
    struct SlideText: Decodable, Hashable { let text: String? }
    struct Preparing: Decodable, Hashable { let file: String? }
    struct PendingEdit: Decodable, Hashable { let accept: Bool? }

    /// The row id: every request about the cut names it.
    let ref: String
    let job: String
    let title: String
    let stage: String
    let kind: String?
    let version: Int?
    let seconds: Double?
    let mode: String?
    let script: String?
    let voiceScript: String?
    let recorded: Bool?
    let localOrigin: Bool?
    let local: Bool?
    let cloudExtras: Bool?
    let extrasNote: String?
    let final: String?
    let changesRequested: Bool?
    let finishing: Bool?
    let rendering: String?
    let renderError: String?
    let pendingEdit: PendingEdit?
    let note: String?
    let clipNotes: [ClipNote]?
    /// Whether the server has the cut's clip list, so notes can be pinned to clips.
    let clips: Bool?
    let caption: String?
    let hook: String?
    let hookBurned: String?
    let hookOptions: [String]?
    let coverAt: Double?
    let coverAssetId: String?
    let trial: String?
    let placement: String?
    let choicesSavedAt: String?
    let collaborators: [String]?
    let userTags: [String]?
    let plan: Plan?
    let scheduledFor: String?
    /// The calendar post this cut became, once scheduled.
    let postId: String?
    let approval: Approval?
    let edits: Edits?
    let slides: [String]?
    let slideText: [String: SlideText]?
    let slideSize: Size?
    let slideStamps: [String: String]?
    let preparing: [Preparing]?

    var id: String { ref }

    /// When it goes out.
    var scheduledDate: Date? { scheduledFor.flatMap(serverDate) }
}

/// The server sends ISO 8601, with or without fractional seconds.
func serverDate(_ text: String) -> Date? {
    (try? Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)))
        ?? (try? Date(text, strategy: .iso8601))
}

// MARK: - What it is (lib/reels/cut-display.ts, components/reels/picture-logic.ts)

extension ReelCut {
    var isPicture: Bool { kind == "carousel" || kind == "image" }
    /// A single picture shaped 9:16: it only goes to Story.
    var isPictureStory: Bool { kind == "image" && slideSize?.width == 1080 && slideSize?.height == 1920 }
    var videoFile: String { final == nil ? "preview" : "final" }

    /// A voice-over is something the reviewer records: only a cut with a script for one asks for it.
    var asksForVoiceOver: Bool {
        mode == "voice" && recorded != true && !(script ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var soundLabel: String {
        if recorded == true || asksForVoiceOver { return "voice-over" }
        return mode == "voice" ? "talking" : "no voice-over"
    }

    /// Width divided by height of a picture piece's slides.
    var slideAspect: Double {
        if isPictureStory { return 9.0 / 16.0 }
        guard let s = slideSize, s.width > 0, s.height > 0 else { return 4.0 / 5.0 }
        return min(1.91, max(4.0 / 5.0, s.width / s.height))
    }

    var pictureSubtitle: String {
        if isPictureStory { return "Photo Story" }
        return kind == "image" ? "Single picture" : "Carousel · \(slides?.count ?? 0) pictures"
    }

    var postsToLine: String {
        if isPictureStory { return "Posts to Instagram as a Story. A Story has no caption." }
        return kind == "image" ? "Posts to Instagram as a single picture" : "Posts to Instagram as a carousel of \(slides?.count ?? 0) pictures"
    }

    var subtitle: String {
        if isPicture { return pictureSubtitle }
        let length = "\(Int((seconds ?? 0).rounded()))s"
        let v = localOrigin != true && (version ?? 1) > 1 ? " · v\(version ?? 1)" : ""
        return "\(length)\(v)\(inFirstReview ? "" : " · \(soundLabel)")"
    }

    /// The reviewer's note and pinned clip notes on a sent-back cut, on one line.
    var queueNote: String {
        let pinned = clipNotes?.count ?? 0
        return [note?.replacingOccurrences(of: "\n", with: " · "), pinned > 0 ? "\(pinned) clip note\(pinned > 1 ? "s" : "")" : nil]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// What the editor is working on for a cut that was accepted and handed over.
    var editorStatus: String {
        let line = note?.replacingOccurrences(of: "\n", with: " · ") ?? ""
        let hasEdits = !(edits?.keep ?? []).isEmpty
        if localOrigin != true {
            if !line.isEmpty { return "Changes requested: \(line). Whoever made it sends a new version." }
            return hasEdits ? "Waiting for a new version with your trim." : "Waiting for a new version."
        }
        if !line.isEmpty || !(clipNotes ?? []).isEmpty { return "Changes requested: \(queueNote)" }
        let todo = [
            hasEdits ? "your edit" : nil,
            recorded == true ? "the voice-over mix and captions" : nil,
            (hook ?? "") != (hookBurned ?? "") ? "the opening text" : nil,
        ].compactMap { $0 }
        return todo.isEmpty ? "Waiting for the finished file and caption." : "Waiting for \(todo.joined(separator: ", "))."
    }
}

// MARK: - Which list it is on (lib/reels/review-lists.ts)

enum ReviewPage: CaseIterable {
    case claude, cuts, final, scheduled

    fileprivate var stages: [String] {
        switch self {
        case .claude, .cuts: return ["cut_review", "voiceover"]
        case .final: return ["final_review", "editing"]
        case .scheduled: return ["scheduled"]
        }
    }
}

extension ReelCut {
    var inFirstReview: Bool { stage == "cut_review" || stage == "voiceover" }
    /// Sent back from the first review: with the editor until the notes are cleared.
    var sentBack: Bool { inFirstReview && changesRequested == true && finishing != true }
    /// Accepted and being finished in the background: listed in Final review, not openable yet.
    var finishingInBackground: Bool { inFirstReview && finishing == true }
    var canOpen: Bool { finishing != true }

    func listed(on page: ReviewPage) -> Bool {
        switch page {
        case .claude: return sentBack
        case .cuts: return inFirstReview && !sentBack && finishing != true
        case .final: return page.stages.contains(stage) || finishingInBackground
        case .scheduled: return page.stages.contains(stage)
        }
    }

    func stageOrder(on page: ReviewPage) -> Int {
        finishingInBackground ? -1 : page.stages.firstIndex(of: stage) ?? -1
    }
}

extension [ReelCut] {
    /// A page's cuts: by stage, then job; within a job the server's order is kept.
    /// Scheduled cuts go by when they post, soonest first.
    func listed(on page: ReviewPage) -> [ReelCut] {
        if page == .scheduled {
            return filter { $0.listed(on: page) }
                .enumerated()
                .map { (offset: $0.offset, date: $0.element.scheduledDate ?? .distantFuture, cut: $0.element) }
                .sorted { ($0.date, $0.offset) < ($1.date, $1.offset) }
                .map(\.cut)
        }
        return enumerated()
            .filter { $0.element.listed(on: page) }
            .sorted { a, b in
                let (x, y) = (a.element.stageOrder(on: page), b.element.stageOrder(on: page))
                if x != y { return x < y }
                let order = a.element.job.localizedCompare(b.element.job)
                return order == .orderedSame ? a.offset < b.offset : order == .orderedAscending
            }
            .map(\.element)
    }
}

/// "bloomingdales-christmas-hot-cocoa-12-5" as "Bloomingdales christmas hot cocoa".
func humanizeJob(_ slug: String) -> String {
    let tokens = slug.split { $0 == "-" || $0 == "_" }.map(String.init)
    func digits(_ t: String) -> Bool { !t.isEmpty && t.allSatisfy { $0.isASCII && $0.isNumber } }
    var end = tokens.count
    while end > 1 && digits(tokens[end - 1]) { end -= 1 }
    let run = Array(tokens[end...])
    let isDate = run.count == 1
        ? (run[0].count == 6 || run[0].count == 8)
        : run.count <= 3 && run.allSatisfy { $0.count <= 2 || $0.count == 4 }
    let text = (!run.isEmpty && isDate ? Array(tokens[..<end]) : tokens).joined(separator: " ")
    return text.isEmpty ? slug : text.prefix(1).uppercased() + text.dropFirst().lowercased()
}
