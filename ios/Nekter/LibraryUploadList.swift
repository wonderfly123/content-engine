import SwiftUI

/// What is on its way into this brand's library, one row per file.
struct LibraryUploadList: View {
    @ObservedObject var uploads: LibraryUploader
    let brandID: String

    var body: some View {
        let items = uploads.items.filter { $0.brandID == brandID }
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text("Uploads · \(items.filter { $0.stage == .done }.count) of \(items.count) added").font(.headline)
                    Spacer()
                    if items.contains(where: { $0.stage == .done }) {
                        Button("Clear finished") { uploads.clearFinished(brandID: brandID) }.font(.subheadline)
                    }
                }
                ForEach(items) { row($0) }
            }
            .padding(12)
            .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 12))
            .tint(.orange)
        }
    }

    private func row(_ item: LibraryUploader.Item) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Image(systemName: item.isVideo ? "video" : "photo").foregroundStyle(.secondary).accessibilityHidden(true)
                Text(item.name).font(.subheadline.weight(.medium)).lineLimit(1).truncationMode(.middle)
                Spacer()
                switch item.stage {
                case .waiting, .preparing, .checking, .uploading:
                    Button("Cancel") { uploads.cancel(item.id) }
                        .accessibilityLabel("Cancel \(item.name)")
                case .failed:
                    Button("Retry") { uploads.retry(item.id) }
                        .accessibilityLabel("Retry \(item.name)")
                    Button { uploads.remove(item.id) } label: { Image(systemName: "xmark") }
                        .accessibilityLabel("Remove \(item.name)")
                case .done:
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).accessibilityHidden(true)
                case .held, .finishing:
                    EmptyView()
                }
            }
            .font(.subheadline)
            .buttonStyle(.borderless)

            switch item.stage {
            case .waiting: line("Waiting")
            case .preparing:
                ProgressView(value: min(max(item.fraction, 0), 1))
                line("Getting it from your phone")
            case .checking: line("Checking the library")
            case .uploading:
                ProgressView(value: min(max(item.fraction, 0), 1))
                line("Uploading \(Int(min(max(item.fraction, 0), 1) * 100))%")
            case .finishing:
                ProgressView(value: 1)
                line("Finishing")
            case .done: line("Added to the library")
            case .held(let notice):
                line(notice)
                HStack(spacing: 12) {
                    Button("Skip") { uploads.remove(item.id) }.buttonStyle(.bordered)
                    Button("Upload anyway") { uploads.uploadAnyway(item.id) }.buttonStyle(.bordered)
                }
                .font(.subheadline)
            case .failed(let text):
                Text(text).font(.footnote).foregroundStyle(.red)
            }
        }
    }

    private func line(_ text: String) -> some View {
        Text(text).font(.footnote).foregroundStyle(.secondary)
    }
}
