import SwiftUI

/// One post (or planned cut) on a day: its picture, time, name, where it goes, and a status worth telling.
struct AgendaRow: View {
    let entry: CalendarEntry
    var picture: String?
    var reason: String?
    let api: API

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            thumbnail
                .frame(width: 44, height: 78)
                .clipShape(RoundedRectangle(cornerRadius: 8))
                .overlay {
                    if case .planned = entry {
                        RoundedRectangle(cornerRadius: 8).strokeBorder(.secondary, style: StrokeStyle(lineWidth: 1, dash: [4]))
                    }
                }
            VStack(alignment: .leading, spacing: 3) {
                Text(entry.date.formatted(date: .omitted, time: .shortened)).font(.caption.weight(.semibold)).foregroundStyle(.orange)
                switch entry {
                case .post(let post, let cut):
                    lines(post.name(cut), post.destination(cut), collab: !post.collaborators(cut).isEmpty)
                    if let status = post.statusLabel {
                        Text(status).font(.caption.weight(.medium)).foregroundStyle(post.status == "failed" ? Color.red : Color.secondary)
                    }
                    if post.status == "failed", let reason, !reason.isEmpty {
                        Text(reason).font(.caption).foregroundStyle(.red).lineLimit(3)
                    }
                case .planned(let cut, _):
                    lines(cut.title, cut.plannedDestination, collab: !(cut.plan?.collaborators ?? []).isEmpty)
                    Text("Planned, not scheduled").font(.caption).foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func lines(_ name: String, _ place: Destination, collab: Bool) -> some View {
        Text(name).font(.subheadline.weight(.medium)).lineLimit(2).multilineTextAlignment(.leading)
        HStack(spacing: 4) {
            PlaceLine(place: place)
            if collab { Image(systemName: "person.2").accessibilityLabel("With collaborators") }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
    }

    @ViewBuilder private var thumbnail: some View {
        switch entry {
        case .post(let post, let cut):
            if let cut { Poster(cut: cut, api: api) } else { DraftPicture(draftID: post.draftId, link: picture) }
        case .planned(let cut, _):
            Poster(cut: cut, api: api)
        }
    }
}

/// The picture attached to a draft, for a post with no cut behind it.
struct DraftPicture: View {
    let draftID: String
    let link: String?
    @State private var image: UIImage?

    var body: some View {
        Color(.secondarySystemBackground)
            .overlay {
                if let image {
                    Image(uiImage: image).resizable().scaledToFill()
                } else {
                    Image(systemName: "film").foregroundStyle(.secondary)
                }
            }
            .clipped()
            .task(id: "\(draftID)-\(link != nil)") { await load() }
    }

    private func load() async {
        let key = "draft-\(draftID)"
        if let cached = PosterCache.shared.image(key) { image = cached; return }
        guard let link, let url = URL(string: link, relativeTo: Config.appBase),
              let made = try? await PosterCache.picture(from: url, side: 640) else { return }
        PosterCache.shared.keep(made, key)
        image = made
    }
}
