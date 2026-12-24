import SwiftUI

/// The send-back sheet's scrubber: one block per clip, as wide as the clip is long, numbered, with the
/// playhead over them. Drag to move through the video; tap a clip to jump to its start.
struct ClipStrip: View {
    let spans: [ClipSpan]
    /// Clips (counting from 1) that have a note.
    let noted: Set<Int>
    @ObservedObject var player: LoopPlayer

    @State private var dragging = false

    private var total: Double { max(spans.last?.to ?? 0, 0.1) }
    /// A finger that moves less than this is a tap.
    private static let slop: CGFloat = 8

    var body: some View {
        VStack(spacing: 6) {
            GeometryReader { box in
                let width = box.size.width
                let current = spans.clip(at: player.time)
                ZStack(alignment: .topLeading) {
                    ForEach(spans) { span in
                        let wide = max((span.to - span.from) / total * width - 1, 1)
                        block(span, wide: wide, current: span.clip == current?.clip)
                            .offset(x: span.from / total * width)
                    }
                    Capsule()
                        .fill(.primary)
                        .frame(width: 3, height: 46)
                        .offset(x: min(max(player.time / total, 0), 1) * width - 1.5, y: -3)
                }
                // The blocks are only offset, so without this the touch area is as wide as one of them.
                .frame(width: width, height: 40, alignment: .topLeading)
                .contentShape(Rectangle())
                .gesture(
                    DragGesture(minimumDistance: 0)
                        .onChanged { drag in
                            if !dragging {
                                guard abs(drag.translation.width) > Self.slop else { return }
                                dragging = true
                                player.scrubbing(true)
                            }
                            player.seek(time(drag.location.x, width))
                        }
                        .onEnded { drag in
                            if dragging {
                                dragging = false
                                player.scrubbing(false)
                            } else if hypot(drag.translation.width, drag.translation.height) < Self.slop, let span = spans.clip(at: time(drag.location.x, width)) {
                                player.pause()
                                player.seek(span.start)
                            }
                        }
                )
            }
            .frame(height: 40)
            .disabled(!player.ready)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Position in the video")
            .accessibilityValue(spans.clip(at: player.time).map { "Clip \($0.clip) of \(spans.count)" } ?? "")
            .accessibilityAdjustableAction { direction in
                guard let now = spans.clip(at: player.time) else { return }
                let next = now.clip - 1 + (direction == .increment ? 1 : -1)
                guard spans.indices.contains(next) else { return }
                player.pause()
                player.seek(spans[next].start)
            }
            TimeLine(player: player)
        }
    }

    private func time(_ x: CGFloat, _ width: CGFloat) -> Double {
        min(max(x / max(width, 1), 0), 1) * total
    }

    private func block(_ span: ClipSpan, wide: CGFloat, current: Bool) -> some View {
        RoundedRectangle(cornerRadius: 4)
            .fill(current ? AnyShapeStyle(.orange.opacity(0.45)) : AnyShapeStyle(.quaternary))
            .frame(width: wide, height: 40)
            .overlay {
                // A very short clip has no room for its number.
                if wide >= 13 {
                    Text("\(span.clip)").font(.caption2.monospacedDigit()).lineLimit(1).minimumScaleFactor(0.6)
                }
            }
            .overlay(alignment: .top) {
                if noted.contains(span.clip) {
                    Circle().fill(.orange).frame(width: 7, height: 7).padding(.top, 3)
                }
            }
    }
}
