import AVFoundation
import CoreImage

/// Draws each shot of an edit into the 9:16 frame. In the simulator AVFoundation's own compositor makes pictures in a
/// pixel format the screen refuses (error -19230 at the first frame), so these are drawn in one it always takes.
final class ClipCompositor: NSObject, AVVideoCompositing {
    private static let buffers: [String: any Sendable] = [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        kCVPixelBufferIOSurfacePropertiesKey as String: [String: String](),
        kCVPixelBufferMetalCompatibilityKey as String: true,
    ]
    var sourcePixelBufferAttributes: [String: any Sendable]? { Self.buffers }
    var requiredPixelBufferAttributesForRenderContext: [String: any Sendable] { Self.buffers }

    private let context = CIContext(options: [.cacheIntermediates: false])

    func renderContextChanged(_ newRenderContext: AVVideoCompositionRenderContext) {}

    func startRequest(_ request: AVAsynchronousVideoCompositionRequest) {
        guard let picture = request.renderContext.newPixelBuffer() else {
            return request.finish(with: UploadError(message: "The picture could not be drawn."))
        }
        let frame = CGRect(x: 0, y: 0, width: CVPixelBufferGetWidth(picture), height: CVPixelBufferGetHeight(picture))
        var image = CIImage(color: .black).cropped(to: frame)
        if let layer = (request.videoCompositionInstruction as? AVVideoCompositionInstruction)?.layerInstructions.first,
           let source = request.sourceFrame(byTrackID: layer.trackID) {
            var transform = CGAffineTransform.identity
            _ = layer.getTransformRamp(for: request.compositionTime, start: &transform, end: nil, timeRange: nil)
            let shot = CIImage(cvPixelBuffer: source)
            // The transform counts from the top; Core Image counts from the bottom.
            let turned = CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: 0, ty: shot.extent.height)
                .concatenating(transform)
                .concatenating(CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: 0, ty: frame.height))
            image = shot.transformed(by: turned).composited(over: image).cropped(to: frame)
        }
        context.render(image, to: picture, bounds: frame, colorSpace: CGColorSpace(name: CGColorSpace.itur_709))
        request.finish(withComposedVideoFrame: picture)
    }
}
