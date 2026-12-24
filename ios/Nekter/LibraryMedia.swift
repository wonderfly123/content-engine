import AVFoundation
import CoreTransferable
import CryptoKit
import ImageIO
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// What the website's browser does to a file before it is filed (lib/assets/browser-media.ts,
/// lib/assets/sheet.ts): fingerprint it, read its size and length, and make its small pictures.
enum LibraryMedia {
    struct Facts: Sendable {
        var width: Int?
        var height: Int?
        var duration: Double?

        /// As the complete call takes them; what could not be read is left out.
        var fields: [String: Any] {
            var out: [String: Any] = [:]
            if let width, let height { out["width"] = width; out["height"] = height }
            if let duration { out["durationSec"] = duration }
            return out
        }
    }

    private static let thumbWidth: CGFloat = 512
    private static let viewWidth: CGFloat = 1280

    // MARK: - Out of Photos

    /// A copy of the picked original in a folder of its own, under its own name.
    static func copy(_ item: PhotosPickerItem, onProgress: @escaping @Sendable (Double) -> Void) async throws -> URL {
        let pending = Pending()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                pending.wait(continuation)
                let progress = item.loadTransferable(type: PickedFile.self) { result in
                    switch result {
                    case .success(let file?): pending.finish(.success(file.url))
                    case .success(nil): pending.finish(.failure(UploadError(message: "That file could not be opened from your library.")))
                    case .failure(let error): pending.finish(.failure(UploadError(message: "Your phone could not load that file. \(error.localizedDescription)")))
                    }
                }
                pending.watch(progress, onProgress)
            }
        } onCancel: {
            pending.cancel()
        }
    }

    // MARK: - Fingerprint

    /// The MD5 of the file's bytes, which the library uses only to spot a file it already has.
    static func md5(of file: URL) async -> String? {
        guard let handle = try? FileHandle(forReadingFrom: file) else { return nil }
        defer { try? handle.close() }
        var hash = Insecure.MD5()
        while !Task.isCancelled {
            guard let chunk = try? handle.read(upToCount: 8 * 1024 * 1024), !chunk.isEmpty else {
                return hash.finalize().map { String(format: "%02x", $0) }.joined()
            }
            hash.update(data: chunk)
            await Task.yield()
        }
        return nil
    }

    // MARK: - Facts and pictures

    /// Reads the file and puts its thumbnail and tagging picture where the server asked. A picture that
    /// cannot be made or sent is left out, as on the website: the server has a fallback.
    static func prepare(_ file: URL, video: Bool, into links: UploadAPI.Started.Pictures?) async -> Facts {
        let made = video ? await videoPictures(file) : photoPictures(file)
        await put(made.thumb, to: links?.thumbUrl)
        await put(made.view, to: links?.sheetUrl)
        return made.facts
    }

    private static func put(_ data: Data?, to link: String?) async {
        guard let data, let url = link.flatMap(URL.init(string:)) else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "PUT"
        req.setValue("image/jpeg", forHTTPHeaderField: "Content-Type")
        _ = try? await URLSession.shared.upload(for: req, from: data)
    }

    private typealias Made = (facts: Facts, thumb: Data?, view: Data?)

    private static func photoPictures(_ file: URL) -> Made {
        guard let source = CGImageSourceCreateWithURL(file as CFURL, nil),
              let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              var width = info[kCGImagePropertyPixelWidth] as? Int,
              var height = info[kCGImagePropertyPixelHeight] as? Int, width > 0, height > 0
        else { return (Facts(), nil, nil) }
        // Orientations 5 to 8 turn the picture on its side.
        if (info[kCGImagePropertyOrientation] as? Int ?? 1) >= 5 { swap(&width, &height) }

        func jpeg(_ maxWidth: CGFloat, _ quality: CGFloat) -> Data? {
            let size = fit(CGSize(width: width, height: height), maxWidth)
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: max(size.width, size.height),
            ]
            guard let small = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
            return canvas(size, .white) { UIImage(cgImage: small).draw(in: CGRect(origin: .zero, size: size)) }.jpegData(compressionQuality: quality)
        }
        return (Facts(width: width, height: height), jpeg(thumbWidth, 0.78), jpeg(viewWidth, 0.8))
    }

    /// Six frames (twelve over 20 seconds) tiled left to right, top to bottom, and a thumbnail from the middle one.
    private static func videoPictures(_ file: URL) async -> Made {
        let asset = AVURLAsset(url: file)
        guard let duration = try? await asset.load(.duration).seconds,
              let track = try? await asset.loadTracks(withMediaType: .video).first,
              let (natural, transform) = try? await track.load(.naturalSize, .preferredTransform)
        else { return (Facts(), nil, nil) }
        let shown = natural.applying(transform)
        let size = CGSize(width: abs(shown.width).rounded(), height: abs(shown.height).rounded())
        let length = duration.isFinite && duration > 0 ? duration : nil
        guard size.width > 0, size.height > 0 else { return (Facts(duration: length), nil, nil) }
        let facts = Facts(width: Int(size.width), height: Int(size.height), duration: length)

        let long = (length ?? 0).rounded() > 20
        let count = long ? 12 : 6
        let columns = long ? 4 : 3
        let cell = CGSize(width: long ? 360 : 400, height: max(1, (size.height * (long ? 360 : 400) / size.width).rounded()))
        // The first and last 5% are left out, where clips fade or start on black.
        let total = length ?? 0
        var times: [Double] = [0]
        if total > 0.2 {
            let slice: Double = total * 0.9 / Double(count)
            times = (0..<count).map { (i: Int) -> Double in
                let middle: Double = total * 0.05 + (Double(i) + 0.5) * slice
                return min(total - 0.1, middle)
            }
        }
        let generator = AVAssetImageGenerator(asset: asset)
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 1280, height: 1280)
        generator.requestedTimeToleranceBefore = CMTime(seconds: 0.1, preferredTimescale: 600)
        generator.requestedTimeToleranceAfter = CMTime(seconds: 0.1, preferredTimescale: 600)
        var frames: [UIImage] = []
        for time in times where !Task.isCancelled {
            if let frame = try? await generator.image(at: CMTime(seconds: time, preferredTimescale: 600)).image {
                frames.append(UIImage(cgImage: frame))
            }
        }
        guard !frames.isEmpty else { return (facts, nil, nil) }

        let across = min(columns, frames.count)
        let rows = (frames.count + across - 1) / across
        let sheet = canvas(CGSize(width: CGFloat(across) * cell.width, height: CGFloat(rows) * cell.height), .black) {
            for (i, frame) in frames.enumerated() {
                frame.draw(in: CGRect(x: CGFloat(i % across) * cell.width, y: CGFloat(i / across) * cell.height, width: cell.width, height: cell.height))
            }
        }
        let small = fit(cell, thumbWidth)
        let thumb = canvas(small, .black) { frames[frames.count / 2].draw(in: CGRect(origin: .zero, size: small)) }
        return (facts, thumb.jpegData(compressionQuality: 0.78), sheet.jpegData(compressionQuality: 0.8))
    }

    /// Scaled down to `maxWidth` wide, never up.
    private static func fit(_ size: CGSize, _ maxWidth: CGFloat) -> CGSize {
        size.width <= maxWidth ? size : CGSize(width: maxWidth, height: max(1, (size.height * maxWidth / size.width).rounded()))
    }

    private static func canvas(_ size: CGSize, _ background: UIColor, _ draw: () -> Void) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        format.preferredRange = .standard
        return UIGraphicsImageRenderer(size: size, format: format).image { context in
            background.setFill()
            context.fill(CGRect(origin: .zero, size: size))
            draw()
        }
    }
}

/// The picker's file only lives inside the call that hands it over, so it is copied there.
private struct PickedFile: Transferable {
    let url: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .movie) { try PickedFile(url: keep($0.file)) }
        FileRepresentation(importedContentType: .image) { try PickedFile(url: keep($0.file)) }
    }

    private static func keep(_ file: URL) throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("library-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let kept = folder.appendingPathComponent(file.lastPathComponent)
        try FileManager.default.copyItem(at: file, to: kept)
        return kept
    }
}

/// One wait for the picker, answered once: by the file, or by a cancel.
private final class Pending: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<URL, Error>?
    private var progress: Progress?
    private var watching: NSKeyValueObservation?
    private var cancelled = false

    func wait(_ next: CheckedContinuation<URL, Error>) {
        let over = lock.withLock { () -> Bool in
            if !cancelled { continuation = next }
            return cancelled
        }
        if over { next.resume(throwing: CancellationError()) }
    }

    func watch(_ next: Progress, _ onProgress: @escaping @Sendable (Double) -> Void) {
        let observation = next.observe(\.fractionCompleted) { progress, _ in onProgress(progress.fractionCompleted) }
        let over = lock.withLock { () -> Bool in
            progress = next
            watching = observation
            return cancelled
        }
        if over { next.cancel() }
    }

    func finish(_ result: Result<URL, Error>) {
        let waiting = take()
        // Nobody is waiting any more: the copy is not wanted.
        if waiting == nil, case .success(let url) = result { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        waiting?.resume(with: result)
    }

    func cancel() {
        let running = lock.withLock { () -> Progress? in
            cancelled = true
            return progress
        }
        running?.cancel()
        take()?.resume(throwing: CancellationError())
    }

    private func take() -> CheckedContinuation<URL, Error>? {
        lock.withLock {
            defer { continuation = nil }
            return continuation
        }
    }
}
