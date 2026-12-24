import SwiftUI

/// A cut being remade: what was sent, and everything else to read.
struct SentBackPanel: View {
    let cut: ReelCut
    let api: API
    let video: LoopPlayer

    @State private var choices: CutChoices
    @FocusState private var typing: Bool

    init(cut: ReelCut, api: API, video: LoopPlayer) {
        self.cut = cut
        self.api = api
        self.video = video
        _choices = State(initialValue: .starting(cut))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            CutSection(title: "What was sent") {
                if cut.stage == "editing" {
                    Text(cut.editorStatus).font(.subheadline).foregroundStyle(.secondary)
                } else {
                    if let note = cut.note, !note.isEmpty { Text(note).font(.subheadline) }
                    ForEach(Array((cut.clipNotes ?? []).enumerated()), id: \.offset) { _, pinned in
                        Text("\(pinned.label.map { "\($0): " } ?? "")\(pinned.text ?? "")").font(.subheadline)
                    }
                    if cut.queueNote.isEmpty { Unset(text: "No note.") }
                }
            }
            CutSections(
                cut: cut, api: api, choices: $choices, shownPlace: cut.chosenPlace, shownTime: cut.planTime,
                laterNote: cut.inFirstReview ? "You choose these in Final review." : nil, typing: $typing, video: video
            )
        }
    }
}
