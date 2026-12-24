import SwiftUI

/// One cut in the grid: its poster, title, what it is, and the website's badges.
struct CutTile: View {
    let cut: ReelCut
    let api: API

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Poster(cut: cut, api: api)
                .aspectRatio(9.0 / 16.0, contentMode: .fit)
                .clipShape(RoundedRectangle(cornerRadius: 12))
                .overlay(alignment: .topTrailing) {
                    if !cut.isPicture && cut.inFirstReview && cut.finishing != true && cut.asksForVoiceOver {
                        badge("Voice-over", fill: .orange, text: .white)
                    }
                }
                .overlay(alignment: .bottomLeading) {
                    if cut.finishing == true { badge("Finishing your video") }
                    else if cut.rendering != nil { badge("Rendering your edit") }
                }
            Text(cut.title).font(.subheadline.weight(.medium)).lineLimit(2, reservesSpace: true).multilineTextAlignment(.leading)
            Text(cut.subtitle).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            if cut.stage == "scheduled" {
                Text(postsAt).font(.caption.weight(.medium)).foregroundStyle(.orange)
                PlaceLine(place: cut.destination)
            }
            if cut.stage == "editing" { Text("With the editor").font(.caption.weight(.medium)).foregroundStyle(.secondary) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }

    /// "Jan 8 at 8:00 PM", or just "Scheduled" when the server sent no readable time.
    private var postsAt: String {
        cut.scheduledDate?.formatted(.dateTime.month(.abbreviated).day().hour().minute()) ?? "Scheduled"
    }

    private func badge(_ label: String, fill: Color = Color(.systemBackground).opacity(0.85), text: Color = .primary) -> some View {
        Text(label)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(text)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(fill, in: Capsule())
            .padding(8)
    }
}
