import AVFoundation
import SwiftUI

/// The clip inside its footage: the orange part is what the cut uses. Dragging a handle moves that end.
struct ClipTrimBar: View {
    let clip: CutClip
    let moveStart: (CutClip) -> Void
    let moveEnd: (CutClip) -> Void

    private struct Pull: Equatable {
        let start: Bool
        let by: CGFloat
    }
    @GestureState private var pull: Pull?
    private static let handle: CGFloat = 26

    /// The stretch of footage the bar shows: the clip and some on both sides. It stays put during a drag.
    private var window: ClosedRange<Double> {
        let around = max(clip.dur, 2 * clip.speed)
        return max(0, clip.in - around)...min(clip.reach, clip.in + clip.dur + around)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            GeometryReader { box in
                // The handles sit outside the part they hold, so the ends of the bar keep room for them.
                let width = max(box.size.width - 2 * Self.handle, 1)
                let scale = width / max(window.upperBound - window.lowerBound, 0.001)
                let now = pull.map { moved($0, scale) } ?? clip
                let from = (now.in - window.lowerBound) * scale
                let wide = now.dur * scale
                ZStack(alignment: .topLeading) {
                    RoundedRectangle(cornerRadius: 8).fill(.quaternary)
                    Rectangle().fill(.orange.opacity(0.45))
                        .frame(width: wide)
                        .offset(x: Self.handle + from)
                    grip("chevron.left", start: true, scale: scale).offset(x: from)
                    grip("chevron.right", start: false, scale: scale).offset(x: Self.handle + from + wide)
                }
                .coordinateSpace(.named("bar"))
                .overlay {
                    if pull != nil {
                        Text(String(format: "%.1fs", now.length))
                            .font(.footnote.bold().monospacedDigit())
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(.regularMaterial, in: Capsule())
                            .allowsHitTesting(false)
                    }
                }
            }
            .frame(height: 48)
            // Always room for two lines, so the buttons below stay under a finger tapping them.
            Text(spare).font(.footnote).foregroundStyle(.secondary).lineLimit(2, reservesSpace: true)
        }
        // The Shorter and Longer buttons do the same for VoiceOver.
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spare)
    }

    private var spare: String {
        func enough(_ n: Double) -> Bool { n >= 0.05 }
        func s(_ n: Double) -> String { String(format: "%.1fs", n) }
        switch (enough(clip.spareBefore), enough(clip.spareAfter)) {
        case (true, true): return "You can add up to \(s(clip.spareBefore)) at the start and \(s(clip.spareAfter)) at the end."
        case (true, false): return "You can add up to \(s(clip.spareBefore)) at the start. The end is the end of the footage."
        case (false, true): return "You can add up to \(s(clip.spareAfter)) at the end. The start is the start of the footage."
        case (false, false): return "This clip uses all of its footage, so it can only get shorter."
        }
    }

    private func moved(_ pull: Pull, _ scale: Double) -> CutClip {
        // No further than the bar shows; the next drag starts from there.
        let by = pull.start
            ? max(pull.by / scale, window.lowerBound - clip.in)
            : min(pull.by / scale, window.upperBound - clip.in - clip.dur)
        let seconds = by / clip.speed
        return pull.start ? clip.movingStart(by: seconds) : clip.movingEnd(by: seconds)
    }

    private func grip(_ icon: String, start: Bool, scale: Double) -> some View {
        RoundedRectangle(cornerRadius: 6)
            .fill(.orange)
            .frame(width: Self.handle, height: 48)
            .overlay { Image(systemName: icon).font(.footnote.bold()).foregroundStyle(.white) }
            .contentShape(Rectangle().inset(by: -8))
            .highPriorityGesture(
                DragGesture(minimumDistance: 1, coordinateSpace: .named("bar"))
                    .updating($pull) { drag, state, _ in state = Pull(start: start, by: drag.translation.width) }
                    .onEnded { drag in
                        let clip = moved(Pull(start: start, by: drag.translation.width), scale)
                        if start { moveStart(clip) } else { moveEnd(clip) }
                    }
            )
    }
}

/// The clips in a list, to drag into another order.
struct ClipOrderSheet: View {
    let cut: ReelCut
    let api: API
    let done: ([EditedClip]) -> Void
    @State private var clips: [EditedClip]
    @Environment(\.dismiss) private var dismiss

    init(cut: ReelCut, api: API, clips: [EditedClip], done: @escaping ([EditedClip]) -> Void) {
        self.cut = cut
        self.api = api
        self.done = done
        _clips = State(initialValue: clips)
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(Array(clips.enumerated()), id: \.element.id) { index, item in
                        HStack(spacing: 12) {
                            FootageThumb(cut: cut, api: api, clip: item.clip)
                                .frame(width: 36, height: 64)
                                .clipShape(RoundedRectangle(cornerRadius: 6))
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Clip \(index + 1)").font(.subheadline.weight(.medium))
                                Text([item.clip.label, String(format: "%.1fs", item.clip.shown)].compactMap { $0 }.joined(separator: " · "))
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                        }
                        .accessibilityElement(children: .combine)
                    }
                    .onMove { clips.move(fromOffsets: $0, toOffset: $1) }
                } header: {
                    Text("Hold the lines on the right and drag a clip up or down.").textCase(nil)
                }
            }
            .environment(\.editMode, .constant(.active))
            .navigationTitle("Change order")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") {
                        done(clips)
                        dismiss()
                    }
                }
            }
        }
        .tint(.orange)
    }
}

/// A frame from the middle of a clip, from its footage.
struct FootageThumb: View {
    let cut: ReelCut
    let api: API
    let clip: CutClip

    @State private var image: UIImage?
    @State private var failed = false

    /// To the half second, so a small trim does not fetch a new picture.
    private var seconds: Double { ((clip.in + clip.dur / 2) * 2).rounded(.down) / 2 }
    private var key: String { "footage-\(clip.file)-\(seconds)" }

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
            .accessibilityHidden(true)
            .task(id: key) { await load() }
    }

    private func load() async {
        failed = false
        if let cached = PosterCache.shared.image(key) { image = cached; return }
        do {
            let url = try await ClipFootage.shared.footage(clip.file, cut: cut, api: api).url
            let made = try await PosterCache.frame(of: url, at: seconds, exact: false)
            PosterCache.shared.keep(made, key)
            image = made
        } catch {
            if !Task.isCancelled { failed = true }
        }
    }
}
