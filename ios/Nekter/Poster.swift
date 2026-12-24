import AVFoundation
import ImageIO
import SwiftUI

/// Small pictures of cuts, kept in memory so scrolling does not fetch them again.
final class PosterCache: @unchecked Sendable {
    static let shared = PosterCache()
    private let images = NSCache<NSString, UIImage>()

    init() { images.totalCostLimit = 80 * 1024 * 1024 }

    func image(_ key: String) -> UIImage? { images.object(forKey: key as NSString) }
    func keep(_ image: UIImage, _ key: String) {
        let cost = image.cgImage.map { $0.bytesPerRow * $0.height } ?? 0
        images.setObject(image, forKey: key as NSString, cost: cost)
    }

    /// One frame of a video, read from the link without downloading the whole file.
    static func frame(of url: URL, at seconds: Double) async throws -> UIImage {
        let generator = AVAssetImageGenerator(asset: AVURLAsset(url: url))
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 360, height: 640)
        generator.requestedTimeToleranceBefore = CMTime(seconds: 0.5, preferredTimescale: 600)
        generator.requestedTimeToleranceAfter = CMTime(seconds: 0.5, preferredTimescale: 600)
        return try await withTaskCancellationHandler {
            let cg = try await generator.image(at: CMTime(seconds: seconds, preferredTimescale: 600)).image
            return UIImage(cgImage: cg)
        } onCancel: {
            generator.cancelAllCGImageGeneration()
        }
    }

    /// A picture from a link, scaled down to at most `side` pixels on its longer edge.
    static func picture(from url: URL, side: Int) async throws -> UIImage {
        let (data, _) = try await URLSession.shared.data(from: url)
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: side,
        ]
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
            throw UploadError(message: "That picture could not be opened.")
        }
        return UIImage(cgImage: cg)
    }
}

/// A tile's picture: a video's cover frame, or a picture piece's small picture. The link is asked
/// for only when the tile is on screen, and the work stops when it scrolls away.
struct Poster: View {
    let cut: ReelCut
    let api: API
    @State private var image: UIImage?
    @State private var failed = false

    private var key: String { "\(cut.ref)-\(cut.version ?? 1)-\(cut.isPicture ? cut.slides?.first.flatMap { cut.slideStamps?[$0] } ?? "" : "\(cut.coverAt ?? 1)")" }

    var body: some View {
        Color.black
            .overlay {
                if let image {
                    Image(uiImage: image).resizable().scaledToFill()
                } else if failed {
                    Image(systemName: cut.isPicture ? "photo" : "play.slash").foregroundStyle(.gray)
                } else {
                    ProgressView().tint(.white)
                }
            }
            .clipped()
            .task(id: key) { await load() }
    }

    private func load() async {
        failed = false
        if let cached = PosterCache.shared.image(key) { image = cached; return }
        do {
            let made = try await cut.isPicture ? picture() : frame()
            PosterCache.shared.keep(made, key)
            image = made
        } catch {
            if !Task.isCancelled { failed = true }
        }
    }

    private func frame() async throws -> UIImage {
        let url = try await api.reelMediaURL(ref: cut.ref, file: cut.videoFile, version: "\(cut.version ?? 1)")
        return try await PosterCache.frame(of: url, at: cut.coverAt ?? 1)
    }

    /// The small list picture, or the first slide when there is none.
    private func picture() async throws -> UIImage {
        let first = cut.slides?.first ?? "slide-01.jpg"
        let version = cut.slideStamps?[first] ?? "\(cut.version ?? 1)"
        do {
            return try await PosterCache.picture(from: try await api.reelMediaURL(ref: cut.ref, file: "thumb.jpg", version: version), side: 640)
        } catch {
            try Task.checkCancellation()
            return try await PosterCache.picture(from: try await api.reelMediaURL(ref: cut.ref, file: first, version: version), side: 640)
        }
    }
}
