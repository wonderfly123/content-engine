// apple_sdr: decode an HDR (HLG / PQ / Dolby Vision) movie with Apple's own HDR-to-SDR tone mapping, the one
// AVFoundation uses for Photos, QuickTime and AVAssetImageGenerator, and write upright SDR frames to stdout as raw 8-bit
// NV12 (video range).
//
//   apple_sdr <movie> <width> <height> [--seconds S] [--cfr NUM/DEN] [--pts <file>]
//
// width x height is the upright output size (the track's rotation is applied, the scaling is Apple's).
// Colour of the frames: SDR, BT.2020 primaries, BT.709 transfer, BT.2020 YCbCr matrix: exactly the SDR image
// AVAssetImageGenerator returns for these clips. The caller converts the primaries to BT.709 (ffmpeg colorspace filter);
// asking AVFoundation for BT.709 primaries directly gives a frame about 8 levels brighter than Apple's own colour-managed
// rendering of the same SDR image (measured: 29.7 dB against it, 40.5 dB with the ffmpeg conversion).
// Timing: by default one output frame per source frame at the source's own times (sourceTrackIDForFrameTiming).
// --cfr NUM/DEN renders a constant NUM/DEN frames per second grid instead (for clips with truly variable frame timing).
// --pts writes each frame's presentation time in seconds, one per line. Errors go to stderr with exit code 1.
// Build: swiftc -O -o apple_sdr apple_sdr.swift   (library_copy.py does this when the binary is missing or older)
import AVFoundation
import CoreVideo
import Foundation

func fail(_ msg: String) -> Never {
    FileHandle.standardError.write(("apple_sdr: " + msg + "\n").data(using: .utf8)!)
    exit(1)
}

let args = Array(CommandLine.arguments.dropFirst())
var seconds = 0.0
var cfr: CMTime?
var ptsPath: String?
var rest: [String] = []
var i = 0
while i < args.count {
    let next = i + 1 < args.count ? args[i + 1] : ""
    switch args[i] {
    case "--seconds": seconds = Double(next) ?? 0; i += 2
    case "--pts": ptsPath = next; i += 2
    case "--cfr":
        let p = next.split(separator: "/").compactMap { Int32($0) }
        guard p.count == 2, p[0] > 0, p[1] > 0 else { fail("--cfr needs NUM/DEN") }
        cfr = CMTime(value: CMTimeValue(p[1]), timescale: p[0]); i += 2
    default: rest.append(args[i]); i += 1
    }
}
guard rest.count == 3, let outW = Int(rest[1]), let outH = Int(rest[2]), outW > 0, outH > 0, outW % 2 == 0, outH % 2 == 0 else {
    fail("usage: apple_sdr <movie> <width> <height> [--seconds S] [--cfr NUM/DEN] [--pts file]   (even width and height)")
}
signal(SIGPIPE, SIG_IGN)

let asset = AVURLAsset(url: URL(fileURLWithPath: rest[0]), options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
guard let track = asset.tracks(withMediaType: .video).first else { fail("no video track") }

// Upright and scaled to the output size: preferred transform, move back to the origin, then scale.
let t = track.preferredTransform
let box = CGRect(origin: .zero, size: track.naturalSize).applying(t)
let xf = t.concatenating(CGAffineTransform(translationX: -box.minX, y: -box.minY))
    .concatenating(CGAffineTransform(scaleX: CGFloat(outW) / abs(box.width), y: CGFloat(outH) / abs(box.height)))

let layer = AVMutableVideoCompositionLayerInstruction(assetTrack: track)
layer.setTransform(xf, at: .zero)
let inst = AVMutableVideoCompositionInstruction()
inst.timeRange = CMTimeRange(start: .zero, duration: CMTimeMaximum(asset.duration, track.timeRange.end))
inst.layerInstructions = [layer]
let comp = AVMutableVideoComposition()
comp.instructions = [inst]
comp.renderSize = CGSize(width: outW, height: outH)
if let c = cfr {
    comp.frameDuration = c
} else {
    let fd = track.minFrameDuration
    comp.frameDuration = fd.isValid && fd.seconds > 0 ? fd : CMTime(value: 1001, timescale: 30000)
    comp.sourceTrackIDForFrameTiming = track.trackID  // one output frame per source frame, at the source's times
}
let primaries = AVVideoColorPrimaries_ITU_R_2020
let transfer = AVVideoTransferFunction_ITU_R_709_2
let matrix = AVVideoYCbCrMatrix_ITU_R_2020
comp.colorPrimaries = primaries
comp.colorTransferFunction = transfer
comp.colorYCbCrMatrix = matrix

let reader: AVAssetReader
do { reader = try AVAssetReader(asset: asset) } catch { fail("reader: \(error)") }
if seconds > 0 { reader.timeRange = CMTimeRange(start: .zero, duration: CMTime(seconds: seconds, preferredTimescale: 600)) }
let out = AVAssetReaderVideoCompositionOutput(videoTracks: [track], videoSettings: [
    kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
    kCVPixelBufferWidthKey as String: outW,
    kCVPixelBufferHeightKey as String: outH,
    AVVideoColorPropertiesKey: [AVVideoColorPrimariesKey: primaries, AVVideoTransferFunctionKey: transfer, AVVideoYCbCrMatrixKey: matrix],
])
out.videoComposition = comp
out.alwaysCopiesSampleData = false
guard reader.canAdd(out) else { fail("cannot add composition output") }
reader.add(out)
guard reader.startReading() else { fail("startReading: \(String(describing: reader.error))") }

var ptsOut: FileHandle?
if let p = ptsPath {
    FileManager.default.createFile(atPath: p, contents: nil)
    ptsOut = FileHandle(forWritingAtPath: p)
}
let stdout = FileHandle.standardOutput
var frame = Data(count: outW * outH * 3 / 2)
var n = 0
while let sb = out.copyNextSampleBuffer() {
    guard let pb = CMSampleBufferGetImageBuffer(sb) else { continue }
    guard CVPixelBufferGetWidth(pb) == outW, CVPixelBufferGetHeight(pb) == outH,
          CVPixelBufferGetPixelFormatType(pb) == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange else {
        fail("unexpected frame \(CVPixelBufferGetWidth(pb))x\(CVPixelBufferGetHeight(pb))")
    }
    CVPixelBufferLockBaseAddress(pb, .readOnly)
    frame.withUnsafeMutableBytes { (dst: UnsafeMutableRawBufferPointer) in
        var off = 0
        for plane in 0..<2 {
            let base = CVPixelBufferGetBaseAddressOfPlane(pb, plane)!
            let stride = CVPixelBufferGetBytesPerRowOfPlane(pb, plane)
            for r in 0..<(plane == 0 ? outH : outH / 2) {
                memcpy(dst.baseAddress! + off, base + r * stride, outW)
                off += outW
            }
        }
    }
    CVPixelBufferUnlockBaseAddress(pb, .readOnly)
    do { try stdout.write(contentsOf: frame) } catch { fail("output closed after \(n) frames") }
    if let h = ptsOut {
        h.write(String(format: "%.6f\n", CMSampleBufferGetPresentationTimeStamp(sb).seconds).data(using: .utf8)!)
    }
    n += 1
}
if reader.status != .completed { fail("reader ended with status \(reader.status.rawValue): \(String(describing: reader.error))") }
try? ptsOut?.close()
FileHandle.standardError.write("apple_sdr: \(n) frames\n".data(using: .utf8)!)
