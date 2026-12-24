import SwiftUI

/// One video or photo, to watch or look at. Read only.
struct LibraryDetailView: View {
    let item: LibraryItem
    let api: API
    /// The detail route's answer, with a fresh link; the list's facts stand in until it comes.
    @State private var detail: LibraryItem?
    @State private var error: String?
    @State private var attempt = 0
    @State private var screenHeight: CGFloat = 800
    @StateObject private var video = LibraryVideoHolder()

    private var shown: LibraryItem { detail ?? item }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if item.plays {
                    LoopVideo(api: api, maxHeight: screenHeight * 0.65, player: video.player, file: file)
                } else if let detail {
                    LibraryPhoto(item: detail).id(attempt)
                } else if error == nil {
                    ProgressView().frame(maxWidth: .infinity, minHeight: 240)
                }
                if let error {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(error).font(.footnote).foregroundStyle(.red)
                        Button("Try again") { attempt += 1 }.buttonStyle(.bordered)
                    }
                }
                facts
            }
            .padding(16)
        }
        .background {
            Color.clear
                .ignoresSafeArea()
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { screenHeight = $0 }
        }
        .navigationTitle(shown.kindName)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .task(id: attempt) { await load() }
    }

    /// Asked for when the player opens (and again on "Try again"), so the link is never an old one.
    private var file: VideoFile {
        VideoFile(id: item.id, link: { [api, id = item.id] in
            guard let url = URL(string: try await api.libraryItem(id).storageUrl) else {
                throw UploadError(message: "That video could not be opened.")
            }
            return url
        }, soundOnly: item.kind == "audio")
    }

    private var facts: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(shown.name).font(.title3.bold())
            if let line = dateLine { Text(line).font(.subheadline).foregroundStyle(.secondary) }
            if let length = shown.length { Text("Length \(length)").font(.subheadline).foregroundStyle(.secondary) }
            if let event = shown.eventName, !event.isEmpty { section("Event", event) }
            if let description = shown.description, !description.isEmpty { section("Description", description) }
            if let tags = shown.tags, !tags.isEmpty { section("Tags", tags.joined(separator: ", ")) }
        }
    }

    private func section(_ title: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(.headline)
            Text(text).font(.subheadline).textSelection(.enabled)
        }
        .padding(.top, 8)
    }

    private var dateLine: String? {
        let style = Date.FormatStyle.dateTime.month(.abbreviated).day().year()
        if let taken = shown.capturedAt.flatMap(serverDate) { return "Taken \(taken.formatted(style))" }
        return shown.createdAt.flatMap(serverDate).map { "Added \($0.formatted(style))" }
    }

    private func load() async {
        error = nil
        do {
            detail = try await api.libraryItem(item.id)
        } catch {
            if !Task.isCancelled { self.error = error.localizedDescription }
        }
    }
}

/// The photo, full width. Falls back to the small picture when the original will not open.
private struct LibraryPhoto: View {
    let item: LibraryItem
    @State private var image: UIImage?
    @State private var failed = false

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                    .accessibilityLabel(item.name)
            } else if failed {
                Text("The picture could not be opened.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, minHeight: 240)
            } else {
                ProgressView().frame(maxWidth: .infinity, minHeight: 240)
            }
        }
        .frame(maxWidth: .infinity)
        .task { await load() }
    }

    private func load() async {
        for url in [item.previewUrl ?? item.storageUrl, item.thumbnailUrl].compactMap({ $0.flatMap(URL.init(string:)) }) {
            if let made = try? await PosterCache.picture(from: url, side: 2000) {
                image = made
                return
            }
            if Task.isCancelled { return }
        }
        failed = true
    }
}

@MainActor
private final class LibraryVideoHolder: ObservableObject {
    let player = LoopPlayer()
}
