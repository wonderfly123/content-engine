import SwiftUI

/// Which sections can be changed on this screen.
struct CutEditable: OptionSet {
    let rawValue: Int
    static let caption = CutEditable(rawValue: 1)
    static let cover = CutEditable(rawValue: 2)
    static let place = CutEditable(rawValue: 4)
    static let time = CutEditable(rawValue: 8)
    static let people = CutEditable(rawValue: 16)
}

/// Caption, cover, where it goes, date and time, collaborators and tags, in that order on every stage.
struct CutSections: View {
    let cut: ReelCut
    let api: API
    @Binding var choices: CutChoices
    var editable: CutEditable = []
    /// What the read-only "Where it goes" and "Date and time" say; nil when nobody has chosen.
    let shownPlace: Destination?
    let shownTime: Date?
    /// Set before Final review: said under these, which are left out altogether when nothing is chosen.
    var laterNote: String?
    /// How an empty list of people reads.
    var noPeople = "Not set yet"
    /// Whether "Use this frame" saves the cover at once (Final review), or waits for "Save changes".
    var coverSaves = true
    var typing: FocusState<Bool>.Binding
    let video: LoopPlayer
    var busy = false
    var coverChanged: () async -> Void = {}

    @State private var suggestions: [CollabSuggestion] = []

    private var story: Bool {
        if cut.isPicture { return cut.isPictureStory }
        return editable.contains(.place) ? choices.place == .story : shownPlace == .story
    }

    private var nothingChosen: Bool {
        (cut.isPicture || shownPlace == nil) && shownTime == nil && choices.invited.isEmpty && choices.tagged.isEmpty
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            CaptionSection(text: $choices.caption, editable: editable.contains(.caption), none: story ? "A Story has no caption." : nil, typing: typing)
            if let laterNote, nothingChosen {
                // The cover the editor picked is still shown; the empty ones are not.
                if !cut.isPicture && (choices.cover.at != nil || choices.cover.photo != nil) { cover }
                Text(laterNote).font(.footnote).foregroundStyle(.secondary)
            } else {
                cover
                PlaceSection(place: $choices.place, autoGraduate: $choices.autoGraduate, editable: editable.contains(.place), shown: shownPlace)
                TimeSection(when: $choices.when, editable: editable.contains(.time), shown: shownTime)
                PeopleSection(
                    label: "Collab with", names: $choices.invited, editable: editable.contains(.people),
                    none: story ? "A Story has no collaborators." : nil, empty: noPeople,
                    max: 3, tooMany: "Instagram allows up to 3 collaborators on a post.",
                    // Only people on screen are suggested here, never an event's or client's account.
                    suggestions: suggestions.filter(\.isPersonOnScreen), recents: false, ref: cut.ref, api: api
                )
                PeopleSection(
                    label: story ? "Mention people" : "Tag people", names: $choices.tagged, editable: editable.contains(.people), empty: noPeople,
                    max: 20, tooMany: story ? "You can mention up to 20 people." : "Instagram allows up to 20 people tagged on a post.",
                    help: story ? "Public accounts only." : nil, suggestions: suggestions, recents: true, ref: cut.ref, api: api
                )
                if let laterNote { Text(laterNote).font(.footnote).foregroundStyle(.secondary) }
            }
        }
        .task(id: editable.contains(.people)) {
            if editable.contains(.people) { suggestions = await api.collabSuggestions(ref: cut.ref) }
        }
    }

    private var cover: some View {
        CoverSection(
            cut: cut, api: api, cover: $choices.cover, editable: editable.contains(.cover), story: story,
            saves: coverSaves, disabled: busy, video: video, changed: coverChanged
        )
    }
}
