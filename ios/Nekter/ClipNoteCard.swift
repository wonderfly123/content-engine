import SwiftUI

/// One note on one clip: the clip's picture and time, what should change, and one-tap words for it.
struct ClipNoteCard: View {
    let cut: ReelCut
    let api: API
    @Binding var note: PinnedNote
    var focus: FocusState<UUID?>.Binding
    let disabled: Bool
    /// Moves the video to this clip.
    let jump: () -> Void
    let remove: () -> Void

    /// The website's one-tap notes (components/reels/clip-notes.tsx).
    private static let quick = [
        ("Shorter", "Make this shorter"),
        ("Longer", "Hold this longer"),
        ("Swap shot", "Swap this for a different shot"),
        ("Remove", "Remove this"),
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                Button(action: jump) {
                    HStack(spacing: 10) {
                        ClipThumb(cut: cut, api: api, seconds: (note.from + note.to) / 2)
                            .frame(width: 45, height: 80)
                            .clipShape(RoundedRectangle(cornerRadius: 8))
                        Text(note.label).font(.subheadline.weight(.medium).monospacedDigit()).multilineTextAlignment(.leading)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityHint("Shows this clip in the video")
                Spacer(minLength: 0)
                Button("Remove", role: .destructive, action: remove)
                    .font(.subheadline)
                    .buttonStyle(.borderless)
                    .disabled(disabled)
                    .accessibilityLabel("Remove the note on clip \(note.clip)")
            }
            TextField("What should change in this clip?", text: Binding(get: { note.text }, set: { note.text = PinnedNote.limited($0) }), axis: .vertical)
                .lineLimit(2...5)
                .focused(focus, equals: note.id)
                .padding(12)
                .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(Self.quick, id: \.0) { label, words in
                        Button(label) { add(words) }
                            .font(.footnote)
                            .buttonStyle(.bordered)
                            .tint(.orange)
                            .disabled(disabled)
                    }
                }
            }
        }
        .padding(12)
        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 12))
    }

    /// Fills an empty field, or takes the place of another one-tap note; typed words are added to.
    private func add(_ words: String) {
        let now = note.trimmed
        note.text = now.isEmpty || Self.quick.contains { $0.1 == now } ? words : PinnedNote.limited("\(now). \(words)")
    }
}

/// A frame from the middle of a clip.
private struct ClipThumb: View {
    let cut: ReelCut
    let api: API
    let seconds: Double

    @State private var image: UIImage?
    @State private var failed = false

    private var key: String { "\(cut.ref)-\(cut.version ?? 1)-clip-\(seconds)" }

    var body: some View {
        Color.black
            .overlay {
                if let image {
                    Image(uiImage: image).resizable().scaledToFill()
                } else if failed {
                    Image(systemName: "play.slash").foregroundStyle(.gray)
                } else {
                    ProgressView().tint(.white)
                }
            }
            .clipped()
            .task(id: key) { await load() }
    }

    private func load() async {
        failed = false
        if let cached = PosterCache.shared.image(key) { image = cached; return }
        do {
            let url = try await api.reelMediaURL(ref: cut.ref, file: cut.videoFile, version: "\(cut.version ?? 1)")
            let made = try await PosterCache.frame(of: url, at: seconds, exact: true)
            PosterCache.shared.keep(made, key)
            image = made
        } catch {
            if !Task.isCancelled { failed = true }
        }
    }
}
