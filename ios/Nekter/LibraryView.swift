import PhotosUI
import SwiftUI

/// The pages of the library fetched so far.
@MainActor
final class LibraryModel: ObservableObject {
    @Published private(set) var items: [LibraryItem] = []
    @Published private(set) var loading = false
    @Published private(set) var loadingMore = false
    @Published private(set) var hasMore = false
    @Published private(set) var error: String?
    @Published private(set) var moreError: String?

    private static let page = 60
    /// The server's largest page.
    private static let most = 500
    private var query: LibraryQuery?
    private var landed = 0
    private var loadedAt = Date.distantPast
    /// Goes up with every new load, so a late answer is dropped.
    private var turn = 0

    /// `landed`: how many uploads have finished, so a new one is fetched.
    func show(_ next: LibraryQuery, landed: Int, api: API) async {
        // Coming back to the tab keeps the place, until the picture links are getting old.
        if next == query && landed == self.landed && error == nil && Date.now.timeIntervalSince(loadedAt) < 3600 { return }
        if next != query {
            items = []
            hasMore = false
        }
        query = next
        self.landed = landed
        await reload(api)
    }

    /// From the top, as many as are on screen now.
    func reload(_ api: API) async {
        guard let query else { return }
        turn += 1
        let mine = turn
        loading = true
        loadingMore = false
        moreError = nil
        do {
            let found = try await api.library(query, offset: 0, limit: min(max(items.count, Self.page), Self.most))
            guard mine == turn else { return }
            items = found.assets
            hasMore = found.hasMore
            error = nil
            loadedAt = .now
        } catch {
            guard mine == turn else { return }
            if Task.isCancelled || (error as? URLError)?.code == .cancelled {
                loadedAt = .distantPast
            } else {
                self.error = error.localizedDescription
            }
        }
        loading = false
    }

    func more(_ api: API) async {
        guard let query, hasMore, !loading, !loadingMore else { return }
        let mine = turn
        loadingMore = true
        moreError = nil
        do {
            let found = try await api.library(query, offset: items.count, limit: Self.page)
            guard mine == turn else { return }
            // Something added meanwhile shifts the pages along.
            let have = Set(items.map(\.id))
            items += found.assets.filter { !have.contains($0.id) }
            hasMore = found.hasMore && !found.assets.isEmpty
        } catch {
            guard mine == turn else { return }
            if !Task.isCancelled { moreError = error.localizedDescription }
        }
        loadingMore = false
    }
}

/// The brand's videos and photos, newest first, with upload from the phone (the website's Assets page).
struct LibraryView: View {
    @EnvironmentObject private var auth: AuthStore
    @ObservedObject var store: BrandStore
    @ObservedObject var uploads: LibraryUploader
    @AppStorage("brandID") private var brandID = ""
    @StateObject private var model = LibraryModel()
    @State private var kind = LibraryQuery.Kind.all
    @State private var search = ""
    @State private var picking = false
    @State private var picked: [PhotosPickerItem] = []
    @State private var path: [LibraryItem] = []

    private var api: API { API(token: { [auth] in await auth.token() }) }
    private var brand: Brand? { store.brand(brandID) }
    private var query: LibraryQuery? {
        brand.map { LibraryQuery(brandID: $0.id, kind: kind, search: search.trimmed) }
    }
    private struct Key: Equatable { let query: LibraryQuery?; let landed: Int }

    var body: some View {
        NavigationStack(path: $path) {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Picker("Show", selection: $kind) {
                        ForEach(LibraryQuery.Kind.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                    }
                    .pickerStyle(.segmented)

                    if let brand { LibraryUploadList(uploads: uploads, brandID: brand.id) }
                    if let error = model.error ?? store.error { problem(error) }
                    content
                }
                .padding(16)
            }
            .refreshable {
                await store.load(api)
                await model.reload(api)
            }
            .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search the library")
            .navigationTitle(brand?.name ?? "Library")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { AccountMenu(store: store) }
                // A Viewer looks only; the server refuses an upload from one either way.
                if let brand, brand.canEdit {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Upload") { picking = true }
                            .accessibilityLabel("Upload videos and photos")
                    }
                }
            }
            .navigationDestination(for: LibraryItem.self) { LibraryDetailView(item: $0, api: api) }
        }
        // The original files, not converted copies, as a computer would upload them.
        .photosPicker(isPresented: $picking, selection: $picked, matching: .any(of: [.videos, .images]), preferredItemEncoding: .current)
        .onChange(of: picked) {
            guard !picked.isEmpty, let brand else { return }
            uploads.add(picked, brandID: brand.id, api: api)
            picked = []
        }
        .task(id: Key(query: query, landed: uploads.landed)) {
            guard let query else { return }
            // Waits out the typing.
            if !query.search.isEmpty { try? await Task.sleep(for: .milliseconds(300)) }
            if !Task.isCancelled { await model.show(query, landed: uploads.landed, api: api) }
        }
        .onChange(of: brandID) { path = [] }
    }

    @ViewBuilder private var content: some View {
        if !model.items.isEmpty {
            grid
        } else if model.loading || !store.loaded {
            ProgressView().frame(maxWidth: .infinity).padding(.vertical, 48)
        } else if model.error == nil {
            Text(emptyLine)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 48)
        }
    }

    private var grid: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 3), spacing: 8) {
            ForEach(model.items) { item in
                NavigationLink(value: item) { LibraryTile(item: item) }
                    .buttonStyle(.plain)
            }
            if model.hasMore {
                Section {
                } footer: {
                    if let error = model.moreError {
                        VStack(spacing: 8) {
                            Text(error).font(.footnote).foregroundStyle(.red)
                            Button("Try again") { Task { await model.more(api) } }.buttonStyle(.bordered)
                        }
                    } else {
                        // Comes into view near the end, and again after each page.
                        ProgressView()
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .id(model.items.count)
                            .onAppear { Task { await model.more(api) } }
                    }
                }
            }
        }
    }

    private func problem(_ text: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(text).font(.footnote).foregroundStyle(.red)
            Button("Try again") {
                Task {
                    await store.load(api)
                    await model.reload(api)
                }
            }
            .buttonStyle(.bordered)
        }
    }

    private var emptyLine: String {
        if brand == nil { return "No brand yet. Finish setting up a brand on the website, then pull to refresh." }
        if !search.trimmed.isEmpty { return "Nothing matches that search." }
        let what = switch kind {
        case .all: "videos or photos"
        case .videos: "videos"
        case .photos: "photos"
        }
        return "There are no \(what) in the library yet." + (brand?.canEdit == true ? " Tap Upload to add some." : "")
    }
}

/// One video or photo in the grid.
private struct LibraryTile: View {
    let item: LibraryItem
    @State private var image: UIImage?
    @State private var failed = false

    /// Logos and graphics are shown whole.
    private var whole: Bool { item.kind == "logo" || item.kind == "graphic" }

    var body: some View {
        Color.clear
            .aspectRatio(4.0 / 5.0, contentMode: .fit)
            .overlay {
                if let image {
                    Image(uiImage: image).resizable().aspectRatio(contentMode: whole ? .fit : .fill)
                } else if item.thumbnailUrl != nil && !failed {
                    ProgressView()
                } else {
                    Image(systemName: item.isVideo ? "video" : item.kind == "audio" ? "waveform" : "photo")
                        .font(.title2)
                        .foregroundStyle(.gray)
                }
            }
            .background(.quaternary)
            .clipShape(RoundedRectangle(cornerRadius: 8))
            .overlay(alignment: .bottomTrailing) {
                if item.plays {
                    HStack(spacing: 3) {
                        Image(systemName: "play.fill")
                        if let length = item.length { Text(length).monospacedDigit() }
                    }
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 3)
                    .background(.black.opacity(0.65), in: Capsule())
                    .padding(6)
                }
            }
            .contentShape(Rectangle())
            .accessibilityElement(children: .ignore)
            .accessibilityAddTraits(.isButton)
            .accessibilityLabel([item.kindName, item.name, item.length].compactMap { $0 }.joined(separator: ", "))
            .task(id: item.id) { await load() }
    }

    private func load() async {
        let key = "library-\(item.id)"
        if let cached = PosterCache.shared.image(key) { image = cached; return }
        guard let url = item.thumbnailUrl.flatMap(URL.init(string:)) else { return }
        failed = false
        do {
            let made = try await PosterCache.picture(from: url, side: 480)
            PosterCache.shared.keep(made, key)
            image = made
        } catch {
            if !Task.isCancelled { failed = true }
        }
    }
}
