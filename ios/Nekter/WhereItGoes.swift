import SwiftUI

// Where a post goes, with the website's icon and words (components/organic/place-mark.tsx and
// postMark in lib/calendar/post-view.ts). Every screen that says it reads it from here.

enum Destination: Equatable {
    case grid, reelsOnly, story, carousel, picture
    /// `auto`: Instagram moves it to everyone when it does well.
    case trial(auto: Bool)

    var symbol: String {
        switch self {
        case .grid: return "square.grid.3x3"
        case .reelsOnly: return "film"
        case .trial: return "flask"
        case .story: return "circle.dashed"
        case .carousel: return "square.stack"
        case .picture: return "photo"
        }
    }

    /// The same choice in Final review's "Where it goes"; pictures have none.
    private var choice: Where? {
        switch self {
        case .grid: return .normal
        case .reelsOnly: return .reelsOnly
        case .trial: return .trial
        case .story: return .story
        case .carousel, .picture: return nil
        }
    }

    var label: String { choice?.label ?? (self == .picture ? "Single picture" : "Carousel") }

    var help: String {
        choice?.help ?? "Shows on your profile grid as \(self == .picture ? "a single picture" : "a carousel")."
    }

    /// Who moves a Trial Reel to everyone.
    var graduation: String? {
        guard case .trial(let auto) = self else { return nil }
        return auto ? "Instagram moves it to everyone when it does well." : "You move it to everyone yourself, in Instagram."
    }
}

extension ReelCut {
    /// Where a scheduled or posted cut goes, from its own record.
    var destination: Destination {
        if placement == "story" || isPictureStory { return .story }
        if isPicture { return kind == "image" ? .picture : .carousel }
        if let trial { return .trial(auto: trial == "auto") }
        return placement == "reels-only" ? .reelsOnly : .grid
    }

    /// Where it goes if the plan or a save has said so. A picture piece's shape says it by itself.
    var chosenPlace: Destination? {
        if isPicture { return destination }
        if plan?.mode != nil { return plannedDestination }
        return choicesSavedAt != nil || placement != nil || trial != nil ? destination : nil
    }

    /// Where a planned cut would go.
    var plannedDestination: Destination {
        if isPictureStory || plan?.mode == ReelMode.story.rawValue { return .story }
        if isPicture { return kind == "image" ? .picture : .carousel }
        switch plan?.mode.flatMap(ReelMode.init(rawValue:)) {
        case .trialManual: return .trial(auto: false)
        case .trialAuto: return .trial(auto: true)
        case .reelsOnly: return .reelsOnly
        default: return .grid
        }
    }
}

extension CalendarPost {
    /// The cut's own record wins, else the draft's.
    func destination(_ cut: ReelCut?) -> Destination {
        if let cut { return cut.destination }
        if format == "story" { return .story }
        if format == "image" { return .picture }
        if format == "carousel" || format == "post" { return .carousel }
        if metaJson?.trialReel == true { return .trial(auto: metaJson?.trialAuto == true) }
        return metaJson?.reelsOnly == true ? .reelsOnly : .grid
    }
}

/// The card that says where a post goes and what that means. Read only.
struct WhereItGoes: View {
    let place: Destination

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: place.symbol)
                .font(.title3)
                .foregroundStyle(.orange)
                .frame(width: 28)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(place.label).font(.headline)
                Text(place.help).font(.footnote).foregroundStyle(.secondary)
                if let graduation = place.graduation {
                    Text(graduation).font(.footnote).foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(12)
        .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
        .accessibilityElement(children: .combine)
    }
}

/// Where a post goes on one line, for lists.
struct PlaceLine: View {
    let place: Destination

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: place.symbol).accessibilityHidden(true)
            Text(place.label).lineLimit(1)
        }
        .font(.caption)
        .foregroundStyle(.secondary)
    }
}
