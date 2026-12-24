import SwiftUI

/// Final review's "Cover" row: the cover now, and a way to pick another moment of the video.
struct CoverSection: View {
    let cut: ReelCut
    let api: API
    @Binding var cover: CoverChoice
    let canChange: Bool
    let disabled: Bool
    /// The screen's player, stopped while the picker is up.
    let video: LoopPlayer
    let changed: () async -> Void

    @State private var picking = false

    private var line: String {
        if cover.photo != nil { return "A photo from the library." }
        guard let at = cover.at else { return "No cover yet." }
        return "Frame at \(clockTime(at, hundredths: true))."
    }

    var body: some View {
        HStack(spacing: 12) {
            thumbnail
                .frame(width: 45, height: 80)
                .clipShape(RoundedRectangle(cornerRadius: 8))
            VStack(alignment: .leading, spacing: 4) {
                Text("Cover").font(.headline)
                Text(line).font(.footnote).foregroundStyle(.secondary)
                if canChange && cover.photo != nil { change("Use a video frame instead") }
            }
            Spacer(minLength: 0)
            if canChange && cover.photo == nil { change("Change") }
        }
        .sheet(isPresented: $picking) {
            CoverPicker(cut: cut, api: api, start: cover.at ?? 0) { seconds in
                cover = CoverChoice(at: seconds, photo: nil)
                Task { await changed() }
            }
        }
    }

    @ViewBuilder private var thumbnail: some View {
        if cover.photo == nil && cover.at == nil {
            RoundedRectangle(cornerRadius: 8)
                .strokeBorder(.secondary, style: StrokeStyle(lineWidth: 1, dash: [4]))
                .overlay { Text("none").font(.caption2).foregroundStyle(.secondary) }
        } else {
            Poster(cut: cut, api: api, picked: cover)
        }
    }

    private func change(_ label: String) -> some View {
        Button(label) {
            video.pause()
            picking = true
        }
        .font(.subheadline)
        .tint(.orange)
        .disabled(disabled)
    }
}

/// "0:07", or "0:07.23" with hundredths.
func clockTime(_ seconds: Double, hundredths: Bool = false) -> String {
    let total = hundredths ? Int((seconds * 100).rounded()) : Int(seconds.rounded()) * 100
    let base = String(format: "%d:%02d", total / 6000, total / 100 % 60)
    return hundredths ? base + String(format: ".%02d", total % 100) : base
}
