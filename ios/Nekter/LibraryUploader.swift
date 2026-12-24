import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Videos and photos going from the phone into the library, with the website uploader's requests
/// (components/assets/upload-zone.tsx): look the file up, start, parts, small pictures, complete.
/// The original file is sent as it is.
@MainActor
final class LibraryUploader: ObservableObject {
    enum Stage: Equatable {
        case waiting
        /// Being copied out of Photos (downloaded from iCloud if need be).
        case preparing
        case checking
        /// The library has this file, or had it: waiting for the person to choose.
        case held(String)
        case uploading
        case finishing
        case done
        case failed(String)
    }

    struct Item: Identifiable {
        let id = UUID()
        let brandID: String
        let picked: PhotosPickerItem
        let isVideo: Bool
        var name: String
        var stage = Stage.waiting
        var fraction = 0.0
        var file: URL?
        var size = 0
        var md5: String?
        /// Looked up already, or the person said to upload it anyway.
        var checked = false
        /// Where it failed, when that is still to be reported.
        var report: String?
    }

    @Published private(set) var items: [Item] = []
    /// How many have arrived in the library; the grid fetches again when it goes up.
    @Published private(set) var landed = 0

    private static let atOnce = 2
    /// Files up to this size are looked up before anything is sent; bigger ones are read while they upload.
    private static let hashFirst = 200 * 1024 * 1024
    private var tasks: [UUID: Task<Void, Never>] = [:]
    private var api: API?

    func add(_ picked: [PhotosPickerItem], brandID: String, api: API) {
        self.api = api
        items += picked.map { pick in
            let video = pick.supportedContentTypes.contains { $0.conforms(to: .movie) }
            return Item(brandID: brandID, picked: pick, isVideo: video, name: video ? "Video" : "Photo")
        }
        pump()
    }

    func cancel(_ id: UUID) {
        if let task = tasks[id] {
            task.cancel()
        } else {
            update(id) { $0.stage = .failed("Cancelled.") }
        }
    }

    func retry(_ id: UUID) {
        update(id) { $0.stage = .waiting; $0.fraction = 0; $0.report = nil }
        pump()
    }

    func uploadAnyway(_ id: UUID) {
        update(id) { $0.checked = true }
        retry(id)
    }

    /// Takes a row away: skipping a file already there, or dropping one that is over.
    func remove(_ id: UUID) {
        guard tasks[id] == nil, let item = items.first(where: { $0.id == id }) else { return }
        discard(item.file)
        items.removeAll { $0.id == id }
        reportFailures()
    }

    func clearFinished(brandID: String) {
        items.removeAll { $0.brandID == brandID && $0.stage == .done }
    }

    // MARK: - Two files at a time

    private func pump() {
        while tasks.count < Self.atOnce, let next = items.first(where: { $0.stage == .waiting && tasks[$0.id] == nil }) {
            update(next.id) { $0.stage = $0.file == nil ? .preparing : .uploading; $0.fraction = 0 }
            tasks[next.id] = Task {
                // Keeps going for a while if the app is put away mid-step; the parts themselves carry on regardless.
                let background = UIApplication.shared.beginBackgroundTask(withName: "library-\(next.id)")
                defer { UIApplication.shared.endBackgroundTask(background) }
                await process(next.id)
                tasks[next.id] = nil
                pump()
                reportFailures()
            }
        }
        UIApplication.shared.isIdleTimerDisabled = !tasks.isEmpty
    }

    private func update(_ id: UUID, _ change: (inout Item) -> Void) {
        guard let i = items.firstIndex(where: { $0.id == id }) else { return }
        change(&items[i])
    }

    /// Progress arrives late; it never moves a row that has gone on to something else.
    private func progress(_ id: UUID, _ stage: Stage) -> @Sendable (Double) -> Void {
        { [weak self] fraction in
            Task { @MainActor in self?.update(id) { if $0.stage == stage { $0.fraction = fraction } } }
        }
    }

    private func process(_ id: UUID) async {
        guard let api, let item = items.first(where: { $0.id == id }) else { return }
        let uploads = UploadAPI(target: UploadTarget(library: api.token))
        var mediaId: String?
        var sent = false
        do {
            let file: URL
            if let kept = item.file {
                file = kept
            } else {
                file = try await LibraryMedia.copy(item.picked, onProgress: progress(id, .preparing))
                let size = (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
                update(id) { $0.file = file; $0.name = file.lastPathComponent; $0.size = size }
            }
            try Task.checkCancellation()
            guard let now = items.first(where: { $0.id == id }) else { return }
            guard now.size > 0 else { throw UploadError(message: "That file came out empty. Try picking it again.") }

            var md5 = now.md5
            if !now.checked && now.size <= Self.hashFirst {
                update(id) { $0.stage = .checking }
                md5 = await LibraryMedia.md5(of: file)
                // A lookup that fails is no reason to hold the file back.
                if let md5, let matches = try? await api.libraryMatches(brandID: now.brandID, md5: md5) {
                    let notice = matches.found.first.map { "Already in the library\($0.title.map { " as \"\($0)\"" } ?? "")." }
                        ?? (matches.deleted.contains(md5) ? "You deleted this file before." : nil)
                    if let notice {
                        try Task.checkCancellation()
                        update(id) { $0.md5 = md5; $0.stage = .held(notice) }
                        return
                    }
                }
                update(id) { $0.md5 = md5; $0.checked = true }
            }
            try Task.checkCancellation()
            update(id) { $0.stage = .uploading; $0.fraction = 0 }

            var fields: [String: Any] = ["brandId": now.brandID, "eventName": NSNull()]
            if let md5 { fields["md5"] = md5 }
            let type = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? ""
            let started = try await uploads.start(filename: file.lastPathComponent, size: now.size, contentType: type, extra: fields)
            mediaId = started.mediaId

            // While the bytes go up: the small pictures, and the fingerprint of a big file.
            async let facts = LibraryMedia.prepare(file, video: now.isVideo, into: started.pictures)
            let known = md5
            async let hash = Self.fingerprint(known, file)
            let output = ClipExporter.Output(file: file, filename: file.lastPathComponent, size: now.size, contentType: type)
            let report = progress(id, .uploading)
            let size = Double(now.size)
            let etags = try await Uploader.uploadParts(of: output, started: started, api: uploads) { report(Double($0) / size) }
            sent = true
            try Task.checkCancellation()
            update(id) { $0.stage = .finishing; $0.fraction = 1 }

            var more = await facts.fields
            if let whole = await hash { more["md5"] = whole }
            try await uploads.complete(mediaId: started.mediaId, etags: etags, extra: more)
            update(id) { $0.stage = .done; $0.file = nil }
            discard(file)
            landed += 1
        } catch {
            // Not on this task: a cancelled one cannot send anything.
            if let mediaId { Task.detached { await uploads.abort(mediaId: mediaId) } }
            let cancelled = Task.isCancelled
            let words = cancelled ? "Cancelled." : error.localizedDescription
            update(id) {
                $0.stage = .failed(words)
                $0.report = cancelled ? nil : sent ? "complete" : "upload"
            }
        }
    }

    private nonisolated static func fingerprint(_ known: String?, _ file: URL) async -> String? {
        if let known { return known }
        return await LibraryMedia.md5(of: file)
    }

    private func discard(_ file: URL?) {
        if let file { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
    }

    /// Once nothing is left to do: the files that did not make it, in one report per brand.
    private func reportFailures() {
        let open = items.contains { if case .held = $0.stage { return true }; return $0.stage == .waiting }
        guard let api, tasks.isEmpty, !open else { return }
        for (brandID, failed) in Dictionary(grouping: items.filter { $0.report != nil }, by: \.brandID) {
            let files: [[String: Any]] = failed.prefix(100).map { item in
                let message: String = if case .failed(let text) = item.stage { String(text.prefix(500)) } else { "The upload failed." }
                return ["name": String(item.name.prefix(255)), "size": item.size, "stage": item.report ?? "upload", "message": message]
            }
            for item in failed { update(item.id) { $0.report = nil } }
            Task { try? await api.reportFailedUploads(brandID: brandID, files: files) }
        }
    }
}
