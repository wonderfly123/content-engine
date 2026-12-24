import Foundation

// Where a finished video goes on Instagram, and what Final review starts with
// (lib/reels/placement.ts and finalReviewStart in lib/reels/plan.ts).

/// The server's mode values.
enum ReelMode: String {
    case trialManual = "trial-manual"
    case trialAuto = "trial-auto"
    case normal
    case reelsOnly = "reels-only"
    case story
}

/// The choices shown in "Where it goes"; the two trial modes are one choice with a sub-choice.
enum Where: CaseIterable {
    case normal, reelsOnly, trial, story

    var label: String {
        switch self {
        case .normal: return "Reels and grid"
        case .reelsOnly: return "Reels tab only"
        case .trial: return "Trial Reel"
        case .story: return "Story"
        }
    }

    var help: String {
        switch self {
        case .normal: return "A normal Reel. It shows in the Reels tab and on your profile grid."
        case .reelsOnly: return "A Reel that stays off your profile grid. It can only appear in the Reels tab."
        case .trial: return "Shown only to people who don't follow you yet, and not on your grid."
        case .story: return "Shows for 24 hours, then disappears. A Story has no caption and no cover."
        }
    }

    func mode(autoGraduate: Bool) -> ReelMode {
        switch self {
        case .normal: return .normal
        case .reelsOnly: return .reelsOnly
        case .trial: return autoGraduate ? .trialAuto : .trialManual
        case .story: return .story
        }
    }
}

extension ReelCut {
    /// From the plan if there is one, else the saved choices, else a trial Reel.
    var startingPlacement: (place: Where, autoGraduate: Bool) {
        if let mode = plan?.mode.flatMap(ReelMode.init(rawValue:)) {
            switch mode {
            case .normal: return (.normal, false)
            case .reelsOnly: return (.reelsOnly, false)
            case .trialManual: return (.trial, false)
            case .trialAuto: return (.trial, true)
            case .story: return (.story, false)
            }
        }
        let place: Where
        if placement == "story" { place = .story }
        else if placement == "reels-only" { place = .reelsOnly }
        else if trial != nil { place = .trial }
        else { place = choicesSavedAt != nil ? .normal : .trial }
        return (place, trial == "auto")
    }

    /// The planned time, else the next whole hour.
    var startingTime: Date {
        if let date = plan?.date, let time = plan?.time {
            let f = DateFormatter()
            f.locale = Locale(identifier: "en_US_POSIX")
            f.dateFormat = "yyyy-MM-dd'T'HH:mm"
            if let planned = f.date(from: "\(date)T\(time)") { return planned }
        }
        return Calendar.current.nextDate(after: Date(), matching: DateComponents(minute: 0, second: 0), matchingPolicy: .nextTime) ?? Date().addingTimeInterval(3600)
    }

    /// Who is invited and tagged: the plan's lists, else the cut's saved ones.
    var startingCollaborators: [String] { plan.map { $0.collaborators ?? [] } ?? collaborators ?? [] }
    var startingUserTags: [String] { plan.map { $0.userTags ?? [] } ?? userTags ?? [] }

    /// How a scheduled cut reads.
    var placementLabel: String {
        if isPictureStory { return "photo Story" }
        if isPicture { return kind == "image" ? "picture post" : "carousel" }
        if placement == "story" { return "Story" }
        if let trial { return trial == "auto" ? "Trial Reel, graduates automatically" : "Trial Reel, you graduate it" }
        return placement == "reels-only" ? "Reel in the Reels tab only" : "Reel on the Reels tab and grid"
    }
}
