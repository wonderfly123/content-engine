import SwiftUI
import UIKit

/// What the cut screen's "…" menu does: save the video to share it, and delete the cut.
@MainActor
final class CutMenuActions: ObservableObject {
    struct Saved: Identifiable {
        let id = UUID()
        let url: URL
    }

    /// The downloaded video, while the share sheet is up.
    @Published var sharing: Saved?
    @Published var confirming = false
    @Published private(set) var preparing = false
    @Published private(set) var deleting = false
    @Published private(set) var error: String?

    private var download: Task<Void, Never>?

    /// The website's Download gives what its player shows: the preview in Review and edit, else the finished file.
    func save(_ cut: ReelCut, api: API) {
        guard !preparing else { return }
        preparing = true
        error = nil
        download = Task {
            do {
                let url = try await api.downloadVideo(cut, file: cut.inFirstReview ? "preview" : cut.videoFile)
                if !Task.isCancelled { sharing = Saved(url: url) }
            } catch {
                if !Task.isCancelled { self.error = error.localizedDescription }
            }
            preparing = false
        }
    }

    func stop() { download?.cancel() }

    func delete(_ cut: ReelCut, api: API, done: @escaping (String) async -> Void) {
        deleting = true
        error = nil
        Task {
            do {
                try await api.deleteCut(ref: cut.ref)
                TrimStore.forget(cut)
                await done(cut.inFirstReview ? "Cut deleted" : "Deleted")
            } catch {
                self.error = error.localizedDescription
            }
            deleting = false
        }
    }
}

extension ReelCut {
    /// Where the website offers Delete: Review and edit, and Final review. The server refuses a Viewer.
    func canDelete(_ brand: Brand) -> Bool {
        brand.canEdit && ((inFirstReview && !sentBack && finishing != true) || stage == "final_review")
    }

    /// The website's words for the confirmation, which differ by screen.
    var deleteButton: String { inFirstReview ? "Delete cut" : "Delete" }

    var deleteWarning: String {
        if inFirstReview {
            if isPicture { return "Delete this cut? It leaves review; the pictures are kept." }
            return "Delete this cut? It leaves review; \(localOrigin == true ? "the video file stays on the drive" : "the video file is kept")."
        }
        return "Delete this? It leaves review; \(localOrigin == true ? "the file stays on the drive" : "the file is kept")."
    }
}

/// Set by a panel while it is sending something, when the cut must not be deleted under it.
struct CutBusy: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}

/// The "…" button in the navigation bar, with its confirmation and share sheet.
struct CutMenu: ViewModifier {
    let cut: ReelCut?
    let brand: Brand
    let api: API
    @ObservedObject var actions: CutMenuActions
    let done: (String) async -> Void

    @State private var busy = false

    func body(content: Content) -> some View {
        content
            .onPreferenceChange(CutBusy.self) { value in Task { @MainActor in busy = value } }
            .toolbar {
                if let cut, !cut.isPicture || cut.canDelete(brand) {
                    ToolbarItem(placement: .topBarTrailing) { menu(cut) }
                }
            }
            .confirmationDialog(cut?.deleteWarning ?? "", isPresented: $actions.confirming, titleVisibility: .visible) {
                if let cut {
                    Button("Delete", role: .destructive) { actions.delete(cut, api: api, done: done) }
                    Button("Keep", role: .cancel) {}
                }
            }
            .sheet(item: $actions.sharing) { ShareSheet(url: $0.url) }
            .navigationBarBackButtonHidden(actions.deleting)
            .onDisappear { if actions.sharing == nil { actions.stop() } }
    }

    private func menu(_ cut: ReelCut) -> some View {
        Menu {
            if !cut.isPicture {
                Button("Save video", systemImage: "square.and.arrow.down") { actions.save(cut, api: api) }
                    // In Review and edit a video being remade is not ready to take.
                    .disabled(actions.preparing || (cut.inFirstReview && cut.rendering != nil))
            }
            if cut.canDelete(brand) {
                Button(cut.deleteButton, systemImage: "trash", role: .destructive) {
                    // Puts the keyboard away first, so a caption being typed is saved before the cut goes.
                    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                    actions.confirming = true
                }
                .disabled(busy || actions.deleting)
            }
        } label: {
            Image(systemName: "ellipsis.circle")
        }
        .accessibilityLabel("More")
    }
}

/// What the menu is doing, or why it could not.
struct CutActionStatus: View {
    @ObservedObject var actions: CutMenuActions

    var body: some View {
        if actions.preparing || actions.deleting {
            HStack(spacing: 8) {
                ProgressView()
                Text(actions.deleting ? "Deleting…" : "Preparing…").font(.footnote).foregroundStyle(.secondary)
            }
        }
        if let error = actions.error { Text(error).font(.footnote).foregroundStyle(.red) }
    }
}

/// The system share sheet for a file: save to Photos, send, or copy elsewhere.
private struct ShareSheet: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [url], applicationActivities: nil)
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

extension API {
    /// Takes a cut out of review. The server keeps the file.
    func deleteCut(ref: String) async throws {
        struct Done: Decodable {}
        let _: Done = try await send("DELETE", "api/reels", body: ["ref": ref])
    }

    /// The video as a file on this phone, named as the website's download is.
    func downloadVideo(_ cut: ReelCut, file: String) async throws -> URL {
        let link = try await reelMediaURL(ref: cut.ref, file: file, version: "\(cut.version ?? 1)", download: true)
        let (temporary, response) = try await URLSession.shared.download(from: link)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw UploadError(message: "That video could not be downloaded.") }
        var name = response.suggestedFilename ?? "video.mp4"
        // Photos only takes a file it can tell is a video.
        if !["mp4", "mov", "m4v"].contains((name as NSString).pathExtension.lowercased()) { name = "\((name as NSString).deletingPathExtension).mp4" }
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("save", isDirectory: true)
        try? FileManager.default.removeItem(at: folder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let target = folder.appendingPathComponent(name)
        try FileManager.default.moveItem(at: temporary, to: target)
        return target
    }
}
