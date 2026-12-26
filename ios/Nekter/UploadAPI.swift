import Foundation

struct UploadError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

/// Where clips go: a chat's routes, or the library's.
struct UploadTarget: Sendable {
    let uploads: URL
    /// The signed-in person's access token.
    let token: @Sendable () async -> String?

    /// The library's own routes, signed in. The brand travels in the start call.
    init(library token: @escaping @Sendable () async -> String?) {
        uploads = Config.appBase.appendingPathComponent("api/assets/uploads")
        self.token = token
    }

    init(conversationID: String, token: @escaping @Sendable () async -> String?) {
        uploads = Config.appBase.appendingPathComponent("api/conversations/\(conversationID)/uploads")
        self.token = token
    }
}

/// The upload routes (the same ones the website uses): start, part URLs, complete, done.
struct UploadAPI: Sendable {
    let target: UploadTarget

    struct Started: Decodable {
        /// Where the library wants a photo's or video's small pictures put.
        struct Pictures: Decodable, Sendable { let thumbUrl: String?; let sheetUrl: String? }
        let mediaId: String
        let partSize: Int
        let partCount: Int
        let pictures: Pictures?
    }
    struct PartURL: Decodable { let partNumber: Int; let url: String }
    private struct PartURLs: Decodable { let urls: [PartURL] }
    private struct Failure: Decodable { let message: String?; let error: String? }

    /// `extra`: the fields only the library's start takes.
    func start(filename: String, size: Int, contentType: String, extra: [String: Any] = [:]) async throws -> Started {
        try await post(target.uploads, extra.merging(["filename": filename, "size": size, "contentType": contentType]) { _, fixed in fixed })
    }

    /// Presigned PUT URLs, 50 at a time (the server's limit per call).
    func partURLs(mediaId: String, partNumbers: [Int]) async throws -> [Int: URL] {
        var out: [Int: URL] = [:]
        for start in stride(from: 0, to: partNumbers.count, by: 50) {
            let batch = Array(partNumbers[start..<min(start + 50, partNumbers.count)])
            let res: PartURLs = try await post(target.uploads.appendingPathComponent("\(mediaId)/parts"), ["partNumbers": batch], retries: 3)
            for p in res.urls { if let u = URL(string: p.url) { out[p.partNumber] = u } }
        }
        return out
    }

    func complete(mediaId: String, etags: [Int: String], extra: [String: Any] = [:]) async throws {
        let parts = etags.keys.sorted().map { ["partNumber": $0, "etag": etags[$0]!] as [String: Any] }
        let _: Ignored = try await post(target.uploads.appendingPathComponent("\(mediaId)/complete"), extra.merging(["parts": parts]) { _, fixed in fixed }, retries: 3)
    }

    func abort(mediaId: String) async {
        let _: Ignored? = try? await post(target.uploads.appendingPathComponent("\(mediaId)/abort"), [:])
    }

    func done(mediaIds: [String]) async throws {
        let _: Ignored = try await post(target.uploads.appendingPathComponent("done"), ["mediaIds": mediaIds])
    }

    private struct Ignored: Decodable { init(from decoder: Decoder) throws {} }

    /// `retries`: only for calls that are safe to repeat when the connection drops (part URLs, complete).
    private func post<T: Decodable>(_ url: URL, _ body: [String: Any], retries: Int = 0) async throws -> T {
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
        if let token = await target.token() { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        var attempt = 0
        while true {
            do {
                let (data, res) = try await URLSession.shared.data(for: req)
                let status = (res as? HTTPURLResponse)?.statusCode ?? 0
                guard (200..<300).contains(status) else {
                    let failure = try? JSONDecoder().decode(Failure.self, from: data)
                    throw UploadError(message: failure?.message ?? failure?.error ?? "The server answered \(status).")
                }
                return try JSONDecoder().decode(T.self, from: data)
            } catch let error as URLError {
                if attempt >= retries { throw UploadError(message: "The connection dropped. \(error.localizedDescription)") }
                try await Task.sleep(for: .seconds(1 << attempt))
                attempt += 1
            }
        }
    }
}
