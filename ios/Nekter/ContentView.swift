import SwiftUI

/// Signed in: review and chats. Otherwise: sign in.
struct ContentView: View {
    @EnvironmentObject private var auth: AuthStore

    var body: some View {
        if auth.signedIn {
            HomeView()
        } else {
            SignInView()
        }
    }
}

struct ClipRow: View {
    @EnvironmentObject private var uploader: Uploader
    let clip: Uploader.Clip

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(clip.name).font(.subheadline.weight(.medium)).lineLimit(1)
                    Text(status).font(.caption).foregroundStyle(isFailed ? .red : .secondary)
                }
                Spacer()
                switch clip.stage {
                case .done: Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
                case .failed:
                    Button { uploader.retry(clip.id) } label: { Image(systemName: "arrow.clockwise") }
                    Button { uploader.remove(clip.id) } label: { Image(systemName: "xmark") }.foregroundStyle(.secondary)
                case .waiting: Button { uploader.remove(clip.id) } label: { Image(systemName: "xmark") }.foregroundStyle(.secondary)
                default: EmptyView()
                }
            }
            if showsBar { ProgressView(value: min(1, max(0, clip.fraction))).tint(.orange) }
        }
        .padding(12)
        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 12))
    }

    private var isFailed: Bool { if case .failed = clip.stage { return true }; return false }
    private var showsBar: Bool {
        switch clip.stage {
        case .preparing, .uploading: return true
        default: return false
        }
    }
    private var size: String { ByteCountFormatter.string(fromByteCount: Int64(clip.size), countStyle: .file) }
    private var status: String {
        switch clip.stage {
        case .waiting: return "Waiting"
        case .preparing(let what): return "\(what)… \(Int(clip.fraction * 100))%"
        case .uploading: return "Uploading \(Int(clip.fraction * 100))% of \(size)"
        case .done: return "Uploaded · \(size)"
        case .failed(let why): return why
        }
    }
}
