import SwiftUI

/// Where a cut is, in one word, under its title.
struct StageTag: View {
    let cut: ReelCut

    private var tag: (label: String, color: Color) {
        if cut.sentBack || cut.stage == "editing" { return ("With Claude", .gray) }
        if cut.inFirstReview { return ("Review and edit", .orange) }
        if cut.stage == "final_review" { return cut.plannedAt == nil ? ("Final review", .orange) : ("Planned", .blue) }
        if cut.stage == "posted" { return ("Posted", .green) }
        return ("Scheduled", .blue)
    }

    private func when(_ date: Date) -> String {
        "\(date.formatted(.dateTime.month(.abbreviated).day())) at \(date.formatted(date: .omitted, time: .shortened))"
    }

    var body: some View {
        HStack(spacing: 8) {
            Text(tag.label)
                .font(.caption.weight(.semibold))
                .foregroundStyle(tag.color)
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .background(tag.color.opacity(0.15), in: Capsule())
            if cut.stage == "final_review", let date = cut.plannedAt {
                Text("Planned for \(when(date))").font(.caption).foregroundStyle(.secondary)
            } else if cut.stage == "scheduled" || cut.stage == "posted", let date = cut.scheduledDate {
                // The time and where it goes, up here too: their sections sit below the video.
                Text(when(date)).font(.caption.weight(.semibold))
                PlaceLine(place: cut.destination)
            }
        }
        .accessibilityElement(children: .combine)
    }
}
