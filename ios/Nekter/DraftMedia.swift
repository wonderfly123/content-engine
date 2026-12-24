import AVKit
import SwiftUI

/// The pictures and videos attached to a draft, swiped one at a time. Each is opened through the library's
/// own route, which gives links that work.
struct DraftMedia: View {
    let draftID: String
    let api: API
    @State private var items: [LibraryItem]?
    @State private var error: String?

    var body: some View {
        Group {
            if let error {
                Text(error).font(.footnote).foregroundStyle(.red)
            } else if let items {
                if items.isEmpty {
                    Text("No pictures or video attached yet.").font(.footnote).foregroundStyle(.secondary)
                } else {
                    TabView {
                        ForEach(items) { Piece(item: $0) }
                    }
                    .tabViewStyle(.page(indexDisplayMode: items.count > 1 ? .always : .never))
                    .frame(height: 360)
                    .background(.black)
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                }
            } else {
                ProgressView().frame(maxWidth: .infinity, minHeight: 80)
            }
        }
        .task(id: draftID) { await load() }
    }

    private func load() async {
        error = nil
        do {
            var found: [LibraryItem] = []
            for attached in try await api.draftAttachments(draftID) {
                found.append(try await api.libraryItem(attached.assetId))
            }
            items = found
        } catch {
            if !Task.isCancelled { self.error = error.localizedDescription }
        }
    }

    private struct Piece: View {
        let item: LibraryItem
        @State private var player: AVPlayer?

        var body: some View {
            if item.plays {
                VideoPlayer(player: player)
                    .onAppear { if player == nil { player = URL(string: item.storageUrl).map(AVPlayer.init(url:)) } }
                    .onDisappear { player?.pause() }
            } else {
                AsyncImage(url: URL(string: item.previewUrl ?? item.storageUrl)) { phase in
                    if let image = phase.image {
                        image.resizable().scaledToFit()
                    } else if phase.error != nil {
                        Text("The picture could not be opened.").font(.footnote).foregroundStyle(.white)
                    } else {
                        ProgressView().tint(.white)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .accessibilityLabel(item.name)
            }
        }
    }
}
