import SwiftUI

/// One picture of the brand's library, as the cover picker lists it.
struct LibraryPicture: Decodable, Identifiable, Hashable {
    let id: String
    let label: String?
    let thumbnailUrl: String?

    var name: String { label.flatMap { $0.isEmpty ? nil : $0 } ?? "Library picture" }
}

extension API {
    /// The same pictures the website's cover picker lists (components/reels/slide-library-picker.tsx).
    func libraryPictures(brandID: String, search: String) async throws -> [LibraryPicture] {
        struct List: Decodable { let assets: [LibraryPicture] }
        var query = ["brandId": brandID, "kind": "image", "archived": "false", "limit": "60"]
        if !search.isEmpty { query["search"] = search }
        let res: List = try await send("GET", "api/assets", query: query)
        return res.assets
    }

    /// A library photo as the cover. The server refuses it outside Final review.
    func saveCoverPhoto(ref: String, assetID: String) async throws {
        struct Done: Decodable {}
        let _: Done = try await send("PATCH", "api/reels", body: ["ref": ref, "action": "save_cover_photo", "coverAssetId": assetID])
    }
}

/// Pick a photo from the library, look at it as the cover, and use it.
struct CoverPhotoSheet: View {
    let cut: ReelCut
    let api: API
    let brandID: String
    let saved: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var search = ""
    @State private var pictures: [LibraryPicture] = []
    @State private var loading = true
    @State private var failed = false
    @State private var picked: LibraryPicture?

    var body: some View {
        NavigationStack {
            ScrollView {
                if loading {
                    ProgressView().frame(maxWidth: .infinity).padding(.vertical, 48)
                } else if failed {
                    Text("The library could not be loaded. Try again.").font(.subheadline).foregroundStyle(.red).padding(32)
                } else if pictures.isEmpty {
                    Text(search.trimmed.isEmpty ? "There are no pictures in the library yet." : "No pictures match that.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .padding(32)
                } else {
                    grid
                }
            }
            .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search the library")
            .navigationTitle("Pick a cover photo")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .navigationDestination(item: $picked) { picture in
                CoverPhotoPreview(cut: cut, api: api, picture: picture) {
                    saved(picture.id)
                    dismiss()
                }
            }
        }
        .tint(.orange)
        .task(id: search.trimmed) { await load() }
    }

    private var grid: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 3), spacing: 8) {
            ForEach(pictures) { picture in
                Button { picked = picture } label: {
                    Color.clear
                        .aspectRatio(1, contentMode: .fit)
                        .overlay { LibraryImage(picture: picture) }
                        .background(.quaternary)
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(picture.name)
            }
        }
        .padding(16)
    }

    private func load() async {
        // Waits out the typing.
        if !search.trimmed.isEmpty { try? await Task.sleep(for: .milliseconds(300)) }
        if Task.isCancelled { return }
        do {
            let found = try await api.libraryPictures(brandID: brandID, search: search.trimmed)
            if Task.isCancelled { return }
            pictures = found
            failed = false
        } catch {
            if Task.isCancelled { return }
            failed = true
        }
        loading = false
    }
}

/// The picture cropped to 9:16, as the website shows a photo cover, with the button that saves it.
private struct CoverPhotoPreview: View {
    let cut: ReelCut
    let api: API
    let picture: LibraryPicture
    let used: () -> Void

    @State private var busy = false
    @State private var error: String?

    var body: some View {
        VStack(spacing: 12) {
            Color.black
                .aspectRatio(9.0 / 16.0, contentMode: .fit)
                .overlay { LibraryImage(picture: picture) }
                .clipShape(RoundedRectangle(cornerRadius: 12))
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            Button { Task { await save() } } label: {
                HStack {
                    if busy { ProgressView().tint(.white) }
                    Text("Use this photo").font(.headline)
                }
                .frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(.borderedProminent)
            .tint(.orange)
            .disabled(busy)
            if let error { Text(error).font(.footnote).foregroundStyle(.red) }
        }
        .padding(20)
        .navigationTitle(picture.name)
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(busy)
        .interactiveDismissDisabled(busy)
    }

    private func save() async {
        busy = true
        error = nil
        do {
            try await api.saveCoverPhoto(ref: cut.ref, assetID: picture.id)
            used()
        } catch {
            self.error = error.localizedDescription
            busy = false
        }
    }
}

private struct LibraryImage: View {
    let picture: LibraryPicture

    var body: some View {
        if let url = picture.thumbnailUrl.flatMap(URL.init(string:)) {
            AsyncImage(url: url) { phase in
                if let image = phase.image {
                    image.resizable().scaledToFill()
                } else if phase.error != nil {
                    Image(systemName: "photo").foregroundStyle(.gray)
                } else {
                    ProgressView()
                }
            }
        } else {
            Text(picture.label.flatMap { $0.isEmpty ? nil : $0 } ?? "No preview").font(.caption).foregroundStyle(.secondary).padding(4)
        }
    }
}
