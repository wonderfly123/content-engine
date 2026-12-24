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
    /// `exact` for a chosen cover, so the picture is that very frame.
    static func frame(of url: URL, at seconds: Double, exact: Bool) async throws -> UIImage {
        let generator = AVAssetImageGenerator(asset: AVURLAsset(url: url))
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 360, height: 640)
        let tolerance = CMTime(seconds: exact ? 0 : 0.5, preferredTimescale: 600)
        generator.requestedTimeToleranceBefore = tolerance
        generator.requestedTimeToleranceAfter = tolerance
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

/// A video's cover: a moment in it, or a photo from the library.
struct CoverChoice: Equatable {
    var at: Double?
    var photo: String?
}

/// A tile's picture: a video's cover photo or cover frame, or a picture piece's small picture. The link is asked
/// for only when the tile is on screen, and the work stops when it scrolls away.
struct Poster: View {
    let cut: ReelCut
    let api: API
    /// A cover just saved on this screen, which the cut may not say yet.
    var picked: CoverChoice?
    @State private var image: UIImage?
    @State private var failed = false

    private var cover: CoverChoice { picked ?? CoverChoice(at: cut.coverAt, photo: cut.coverAssetId) }

    private var key: String {
        let shown = cut.isPicture
            ? cut.slides?.first.flatMap { cut.slideStamps?[$0] } ?? ""
            : cover.photo.map { "photo-\($0)" } ?? "\(cover.at ?? 1)"
        return "\(cut.ref)-\(cut.version ?? 1)-\(shown)"
    }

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
            .task(id: key) {
                image = PosterCache.shared.image(key)
                await load()
            }
    }

    private func load() async {
        failed = false
        if let cached = PosterCache.shared.image(key) { image = cached; return }
        do {
            let made: UIImage
            if cut.isPicture {
                made = try await picture()
            } else if let photo = cover.photo {
                made = try await PosterCache.picture(from: try await api.reelMediaURL(ref: cut.ref, file: "cover-photo", version: photo), side: 640)
            } else {
                made = try await frame()
            }
            PosterCache.shared.keep(made, key)
            image = made
        } catch {
            if !Task.isCancelled { failed = true }
        }
    }

    private func frame() async throws -> UIImage {
        let url = try await api.reelMediaURL(ref: cut.ref, file: cut.videoFile, version: "\(cut.version ?? 1)")
        return try await PosterCache.frame(of: url, at: cover.at ?? 1, exact: cover.at != nil)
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
