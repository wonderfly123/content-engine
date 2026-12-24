import SwiftUI

// The sections of a cut's screen. Each looks the same on every stage: `editable` only says whether
// it can be changed there.

/// The quiet line for something nobody has chosen.
struct Unset: View {
    var text = "Not set yet"

    var body: some View {
        Text(text).font(.subheadline).foregroundStyle(.secondary)
    }
}

/// A heading with its content under it.
struct CutSection<Content: View>: View {
    let title: String
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.headline)
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct CaptionSection: View {
    @Binding var text: String
    let editable: Bool
    /// Said instead of a caption, where there can be none.
    var none: String?
    var typing: FocusState<Bool>.Binding

    var body: some View {
        CutSection(title: "Caption") {
            if let none {
                Unset(text: none)
            } else if editable {
                TextField("Caption for the post", text: $text, axis: .vertical)
                    .lineLimit(4...12)
                    .focused(typing)
                    .padding(12)
                    .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
                if typing.wrappedValue {
                    Button("Done") { typing.wrappedValue = false }.frame(maxWidth: .infinity, alignment: .trailing)
                }
            } else if text.trimmed.isEmpty {
                Unset()
            } else {
                Text(text)
                    .font(.subheadline)
                    .textSelection(.enabled)
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
            }
        }
    }
}

/// "Where it goes": the picker where it can change, else the card that says it.
struct PlaceSection: View {
    @Binding var place: Where
    @Binding var autoGraduate: Bool
    let editable: Bool
    /// What the read-only card says.
    let shown: Destination?

    var body: some View {
        CutSection(title: "Where it goes") {
            if editable {
                Picker("Where it goes", selection: $place) {
                    ForEach(Where.allCases, id: \.self) { Text($0.label).tag($0) }
                }
                .padding(.horizontal, 4)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
                Text(place.help).font(.footnote).foregroundStyle(.secondary)
                if place == .trial {
                    ChoiceRow(label: "I move it to everyone myself, in Instagram", picked: !autoGraduate) { autoGraduate = false }
                    ChoiceRow(label: "Instagram moves it to everyone when it does well", picked: autoGraduate) { autoGraduate = true }
                }
            } else if let shown {
                WhereItGoes(place: shown)
            } else {
                Unset()
            }
        }
    }
}

struct TimeSection: View {
    @Binding var when: Date
    let editable: Bool
    let shown: Date?

    var body: some View {
        CutSection(title: "Date and time") {
            if editable {
                DatePicker("Date and time", selection: $when).labelsHidden().tint(.orange)
            } else if let shown {
                Text(shown.formatted(date: .abbreviated, time: .shortened)).font(.subheadline)
            } else {
                Unset()
            }
        }
    }
}

/// "Collab with" and "Tag people": chips and a search where they can change, else the names.
struct PeopleSection: View {
    let label: String
    @Binding var names: [String]
    let editable: Bool
    /// Said instead of the list, where there can be none.
    var none: String?
    var empty = "Not set yet"
    let max: Int
    let tooMany: String
    var help: String?
    let suggestions: [CollabSuggestion]
    let recents: Bool
    let ref: String
    let api: API

    var body: some View {
        if let none {
            CutSection(title: label) { Unset(text: none) }
        } else if editable {
            AccountField(label: label, names: $names, max: max, tooMany: tooMany, help: help, suggestions: suggestions, recents: recents, ref: ref, api: api)
        } else {
            CutSection(title: label) {
                if names.isEmpty {
                    Unset(text: empty)
                } else {
                    Text(names.map { "@\($0)" }.joined(separator: ", ")).font(.subheadline)
                }
            }
        }
    }
}
