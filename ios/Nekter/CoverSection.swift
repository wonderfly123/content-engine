import SwiftUI

/// "Cover": the cover now, and where it can change, a way to pick another moment of the video.
struct CoverSection: View {
    let cut: ReelCut
    let api: API
    @Binding var cover: CoverChoice
    let editable: Bool
    let story: Bool
    /// Final review saves a picked frame at once; a scheduled cut keeps it for "Save changes".
    let saves: Bool
    let disabled: Bool
    /// The screen's player, stopped while the picker is up.
    let video: LoopPlayer
    let changed: () async -> Void
    /// The brand whose library photos can be the cover.
    let brandID: String

    @State private var picking = false
    @State private var choosingPhoto = false

    private var line: String {
        if cut.isPicture { return "The first picture." }
        if cover.photo != nil { return "A photo from the library." }
        guard let at = cover.at else { return "Not set yet" }
        return "Frame at \(clockTime(at, hundredths: true))."
    }

    private var canChange: Bool { editable && !cut.isPicture }

    var body: some View {
        CutSection(title: "Cover") {
            if story {
                Unset(text: "A Story has no cover.")
            } else {
                HStack(spacing: 12) {
                    thumbnail
                        .frame(width: 45, height: 80)
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                    VStack(alignment: .leading, spacing: 4) {
                        Text(line).font(.footnote).foregroundStyle(.secondary)
                        if canChange && cover.photo != nil {
                            if saves {
                                change("Use a video frame instead")
                            } else {
                                Text("To change a photo cover, unschedule first.").font(.footnote).foregroundStyle(.secondary)
                            }
                        }
                    }
                    Spacer(minLength: 0)
                    if canChange && cover.photo == nil { change("Change") }
                }
                // As on the website, a library photo is chosen in Final review only.
                if canChange && cut.stage == "final_review" {
                    Button(cover.photo == nil ? "Use a photo from the library" : "Change photo", systemImage: "photo") {
                        video.pause()
                        choosingPhoto = true
                    }
                    .font(.subheadline)
                    .tint(.orange)
                    .disabled(disabled)
                }
            }
        }
        .sheet(isPresented: $picking) {
            CoverPicker(cut: cut, api: api, start: cover.at ?? 0, saves: saves) { seconds in
                cover = CoverChoice(at: seconds, photo: nil)
                if saves { Task { await changed() } }
            }
        }
        .sheet(isPresented: $choosingPhoto) {
            CoverPhotoSheet(cut: cut, api: api, brandID: brandID) { id in
                cover.photo = id
                Task { await changed() }
            }
        }
    }

    @ViewBuilder private var thumbnail: some View {
        if !cut.isPicture && cover.photo == nil && cover.at == nil {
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
