import SwiftUI

/// A picture piece's slides, swiped one at a time.
struct SlidePager: View {
    let cut: ReelCut
    let api: API
    @State private var index = 0

    private var files: [String] { cut.slides ?? [] }

    var body: some View {
        VStack(spacing: 8) {
            TabView(selection: $index) {
                ForEach(Array(files.enumerated()), id: \.offset) { i, file in
                    Slide(ref: cut.ref, file: file, version: cut.slideStamps?[file] ?? "\(cut.version ?? 1)", api: api)
                        .tag(i)
                        .accessibilityLabel("Slide \(i + 1) of \(files.count): \(cut.title)")
                }
            }
            .tabViewStyle(.page(indexDisplayMode: files.count > 1 ? .always : .never))
            .aspectRatio(cut.slideAspect, contentMode: .fit)
            .frame(maxHeight: 460)
            .background(.black)
            .clipShape(RoundedRectangle(cornerRadius: 12))

            // Text not yet put on the picture is only drawn on the website, so it is written out here.
            if files.indices.contains(index), let text = cut.slideText?[files[index]]?.text, !text.isEmpty {
                Text("Text on this picture: \(text)").font(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    private struct Slide: View {
        let ref: String
        let file: String
        let version: String
        let api: API
        @State private var image: UIImage?
        @State private var error: String?

        var body: some View {
            ZStack {
                if let image {
                    Image(uiImage: image).resizable().scaledToFit()
                } else if let error {
                    Text(error).font(.footnote).foregroundStyle(.white)
                } else {
                    ProgressView().tint(.white)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .task(id: version) { await load() }
        }

        private func load() async {
            let key = "\(ref)-\(file)-\(version)"
            if let cached = PosterCache.shared.image(key) { image = cached; return }
            do {
                let made = try await PosterCache.picture(from: try await api.reelMediaURL(ref: ref, file: file, version: version), side: 1350)
                PosterCache.shared.keep(made, key)
                image = made
                error = nil
            } catch {
                if !Task.isCancelled { self.error = error.localizedDescription }
            }
        }
    }
}
