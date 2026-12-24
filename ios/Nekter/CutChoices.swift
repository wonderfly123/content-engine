import Foundation

/// What a cut's sections show and change: the caption, the cover, where it goes, when, and who is on it.
struct CutChoices: Equatable {
    var caption: String
    var place: Where
    var autoGraduate: Bool
    var when: Date
    var cover: CoverChoice
    var invited: [String]
    var tagged: [String]

    /// Before it is scheduled: the plan's choices, else the saved ones, else where Final review starts.
    static func starting(_ cut: ReelCut) -> CutChoices {
        let start = cut.startingPlacement
        return CutChoices(
            caption: cut.caption ?? "", place: start.place, autoGraduate: start.autoGraduate, when: cut.startingTime,
            cover: CoverChoice(at: cut.coverAt, photo: cut.coverAssetId), invited: cut.startingCollaborators, tagged: cut.startingUserTags
        )
    }

    /// On the calendar: what the cut's own record says, and when its post goes out.
    static func recorded(_ cut: ReelCut, time: Date) -> CutChoices {
        let place: Where
        var auto = false
        switch cut.destination {
        case .story: place = .story
        case .reelsOnly: place = .reelsOnly
        case .trial(let graduates): (place, auto) = (.trial, graduates)
        case .grid, .carousel, .picture: place = .normal
        }
        return CutChoices(
            caption: cut.caption ?? "", place: place, autoGraduate: auto, when: time,
            cover: CoverChoice(at: cut.coverAt, photo: cut.coverAssetId), invited: cut.collaborators ?? [], tagged: cut.userTags ?? []
        )
    }

    /// Takes over what changed on the server, field by field, and keeps what was changed here.
    mutating func follow(from old: CutChoices, to new: CutChoices) {
        if caption == old.caption { caption = new.caption }
        if place == old.place && autoGraduate == old.autoGraduate { (place, autoGraduate) = (new.place, new.autoGraduate) }
        if when == old.when { when = new.when }
        if cover == old.cover { cover = new.cover }
        if invited == old.invited { invited = new.invited }
        if tagged == old.tagged { tagged = new.tagged }
    }

    /// What a scheduled cut is sent: only the fields that differ from `saved` (PATCH /api/reels/schedule).
    /// A Story takes no caption, cover or collaborators, and a picture piece has no mode or cover frame.
    func changes(since saved: CutChoices, on cut: ReelCut) -> [String: Any] {
        let story = cut.isPicture ? cut.isPictureStory : place == .story
        var body: [String: Any] = [:]
        if !story && caption.trimmed != saved.caption.trimmed { body["caption"] = caption }
        if when.toTheMinute != saved.when.toTheMinute { body["when"] = when.toTheMinute.ISO8601Format() }
        if !cut.isPicture {
            let mode = place.mode(autoGraduate: autoGraduate)
            if mode != saved.place.mode(autoGraduate: saved.autoGraduate) { body["mode"] = mode.rawValue }
            if !story, let at = cover.at, saved.cover.at.map({ Int(($0 * 1000).rounded()) }) != Int((at * 1000).rounded()) { body["coverAt"] = at }
        }
        if !story && invited != saved.invited { body["collaborators"] = invited }
        if tagged != saved.tagged { body["userTags"] = tagged }
        return body
    }
}

extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}

extension Date {
    /// As the website's time field.
    var toTheMinute: Date { Date(timeIntervalSince1970: (timeIntervalSince1970 / 60).rounded(.down) * 60) }
}
