import SwiftUI

/// A cut being remade: what was sent, and its caption to read.
struct SentBackPanel: View {
    let cut: ReelCut

    @FocusState private var typing: Bool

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
            CaptionSection(text: .constant(cut.caption ?? ""), editable: false, none: cut.noCaption, typing: $typing)
        }
    }
}
