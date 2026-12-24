import Foundation

// What the server sends, trimmed to what the screens show.

struct Brand: Decodable, Identifiable, Hashable {
    let id: String
    let name: String
    /// How the review routes name the brand. Optional: an older server might leave these three out.
    let slug: String?
    let chatsEnabled: Bool?
    /// The signed-in person's role for this brand.
    let role: String?

    /// Older rows still say "staff" for an editor.
    private var rank: String? { role == "staff" ? "editor" : role }
    /// Viewers look and download only. The server enforces it; this only hides controls.
    var canEdit: Bool { rank != "viewer" }
    /// Approving, scheduling and unscheduling are a Brand admin's.
    var canApprove: Bool { rank != "viewer" && rank != "editor" }
}

struct ThreadSummary: Decodable, Identifiable, Hashable {
    struct Last: Decodable, Hashable { let body: String; let direction: String }
    let id: String
    let kind: String?
    let status: String
    let title: String?
    let lastMessage: Last?

    var name: String { title ?? (kind.map { "New \($0)" } ?? "New video") }
}

struct Cut: Decodable, Identifiable, Hashable {
    struct Music: Decodable, Hashable { let title: String; let silentId: String }
    let key: String
    let title: String
    let seconds: Double
    let previewId: String
    let hookOptions: [String]
    let caption: String
    let music: Music?
    /// The edit list: which clip, from where, for how long, at what speed. Absent from an older server.
    let shots: [Shot]?
    var id: String { key }

    struct Shot: Codable, Hashable {
        var mediaId: String
        /// Where in the clip the shot starts, and how much of the clip it uses (seconds).
        var `in`: Double
        var dur: Double
        var speed: Double
        var cropX: Double?
        var sound: Bool?
    }
}

struct EditorJob: Decodable, Hashable {
    let id: String
    let status: String
    let cuts: [Cut]
    let approvable: Bool
}

struct ChatMessage: Decodable, Identifiable, Hashable {
    let id: String
    let direction: String
    let body: String
    let editor: EditorJob?
    var mine: Bool { direction == "in" }
}

struct ThreadDetail: Decodable {
    struct Conversation: Decodable {
        let id: String
        let kind: String?
        let title: String?
        let status: String
    }
    struct Step: Decodable, Hashable { let label: String }
    struct Editor: Decodable { let running: Bool; let steps: [Step] }
    struct Clip: Decodable, Identifiable { let id: String; let filename: String; let status: String }
    let conversation: Conversation
    let messages: [ChatMessage]
    let clips: [Clip]
    let editor: Editor
}

struct CutSchedule: Decodable {
    /// ready | approved | scheduled | posted, or nil when the chat has no cut yet.
    let stage: String?
    let when: String?
}

/// A file in a form body.
struct FormFile: Sendable {
    let name: String
    let filename: String
    let type: String
    let data: Data
}

/// The website's own routes, called as the signed-in person.
struct API: Sendable {
    let token: @Sendable () async -> String?

    private struct Brands: Decodable { let brands: [Brand] }
    private struct Threads: Decodable { let threads: [ThreadSummary] }
    private struct Started: Decodable { let conversationId: String? }
    /// A refusal: most routes send `error` as words, the calendar's send a code and sometimes words.
    private struct Failure: Decodable {
        private struct Detail: Decodable { let code: String?; let message: String? }
        private enum Key: String, CodingKey { case error, message }
        let text: String?

        init(from decoder: Decoder) throws {
            let box = try decoder.container(keyedBy: Key.self)
            let message = try? box.decode(String.self, forKey: .message)
            let detail = try? box.decode(Detail.self, forKey: .error)
            let words = detail?.code == "past_target" ? "Pick a time in the future." : detail?.message
            text = message ?? words ?? (try? box.decode(String.self, forKey: .error))
        }
    }
    private struct Ignored: Decodable { init(from decoder: Decoder) throws {} }

    func brands() async throws -> [Brand] {
        let res: Brands = try await send("GET", "api/brands")
        return res.brands
    }

    func threads(brandID: String) async throws -> [ThreadSummary] {
        let res: Threads = try await send("GET", "api/conversations", query: ["brandId": brandID])
        return res.threads
    }

    /// The New reel / New story buttons. Returns the new chat's id.
    func startThread(brandID: String, kind: String) async throws -> String {
        let res: Started = try await send("POST", "api/conversations", body: ["brandId": brandID, "kind": kind])
        guard let id = res.conversationId else { throw UploadError(message: "The chat was not created.") }
        return id
    }

    func thread(_ id: String) async throws -> ThreadDetail {
        try await send("GET", "api/conversations/\(id)")
    }

    func say(_ text: String, in id: String) async throws {
        let _: Ignored = try await send("POST", "api/conversations/\(id)/messages", body: ["body": text], timeout: 300)
    }

    func approve(_ id: String) async throws {
        let _: Ignored = try await send("POST", "api/conversations/\(id)/approve", body: [:])
    }

    func schedule(_ id: String) async throws -> CutSchedule {
        try await send("GET", "api/conversations/\(id)/schedule")
    }

    /// `when`: "now", "tonight", or an ISO date-time.
    func setSchedule(_ id: String, when: String) async throws {
        let _: Ignored = try await send("POST", "api/conversations/\(id)/schedule", body: ["when": when])
    }

    func unschedule(_ id: String) async throws {
        let _: Ignored = try await send("DELETE", "api/conversations/\(id)/schedule")
    }

    /// Where to send a cut finished on this phone.
    func startFinal(_ id: String, jobID: String, cutKey: String, size: Int) async throws -> URL {
        struct Link: Decodable { let uploadUrl: String }
        let res: Link = try await send("POST", "api/conversations/\(id)/final", body: ["jobId": jobID, "cutKey": cutKey, "size": size])
        guard let url = URL(string: res.uploadUrl) else { throw UploadError(message: "The server gave no place to send the video.") }
        return url
    }

    /// The file is up: from now on the chat plays, approves and posts this version.
    func completeFinal(_ id: String, jobID: String, cutKey: String, size: Int, seconds: Double, shots: [Cut.Shot]) async throws {
        let list: [[String: Any]] = shots.map { s in
            var shot: [String: Any] = ["mediaId": s.mediaId, "in": s.in, "dur": s.dur, "speed": s.speed, "cropX": s.cropX.map { $0 as Any } ?? NSNull()]
            if s.sound == true { shot["sound"] = true }
            return shot
        }
        let body: [String: Any] = ["jobId": jobID, "cutKey": cutKey, "size": size, "seconds": seconds, "shots": list]
        let _: Ignored = try await send("PATCH", "api/conversations/\(id)/final", body: body)
    }

    /// A ten-minute link to play a video. The route answers with a redirect; the link is where it points.
    func mediaURL(_ mediaID: String) async throws -> URL {
        try await redirect(from: Config.appBase.appendingPathComponent("api/media/\(mediaID)"), failure: "That video could not be opened.")
    }

    /// Where a media route's redirect points. The players cannot send the token, so it is resolved here first.
    func redirect(from url: URL, failure: String) async throws -> URL {
        var req = URLRequest(url: url)
        req.cachePolicy = .reloadIgnoringLocalCacheData
        if let token = await token() { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        let (_, res) = try await URLSession.shared.data(for: req, delegate: NoRedirect())
        guard let http = res as? HTTPURLResponse, (300..<400).contains(http.statusCode), let location = http.value(forHTTPHeaderField: "Location"), let target = URL(string: location) else {
            throw UploadError(message: failure)
        }
        return target
    }

    func send<T: Decodable>(_ method: String, _ path: String, query: [String: String] = [:], body: [String: Any]? = nil, timeout: TimeInterval = 60) async throws -> T {
        var req = try await request(method, path, query: query, timeout: timeout)
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        return try await perform(req)
    }

    /// The same, with a form (multipart) body of plain text fields, and at most one file.
    func sendForm<T: Decodable>(_ path: String, fields: [(String, String)], file: FormFile? = nil, timeout: TimeInterval = 120) async throws -> T {
        var req = try await request("POST", path, timeout: timeout)
        let boundary = "nekter-\(UUID().uuidString)"
        req.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        var body = ""
        for (name, value) in fields {
            body += "--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n"
        }
        var data = Data(body.utf8)
        if let file {
            data.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(file.name)\"; filename=\"\(file.filename)\"\r\nContent-Type: \(file.type)\r\n\r\n".utf8))
            data.append(file.data)
            data.append(Data("\r\n".utf8))
        }
        data.append(Data("--\(boundary)--\r\n".utf8))
        req.httpBody = data
        return try await perform(req)
    }

    private func request(_ method: String, _ path: String, query: [String: String] = [:], timeout: TimeInterval) async throws -> URLRequest {
        var parts = URLComponents(url: Config.appBase.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty { parts.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) } }
        var req = URLRequest(url: parts.url!, timeoutInterval: timeout)
        req.httpMethod = method
        // Always the server's current answer: a remembered copy would hide new messages and cuts.
        req.cachePolicy = .reloadIgnoringLocalCacheData
        guard let token = await token() else { throw UploadError(message: "Please sign in again.") }
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return req
    }

    private func perform<T: Decodable>(_ req: URLRequest) async throws -> T {
        let (data, res) = try await URLSession.shared.data(for: req)
        let status = (res as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let failure = try? JSONDecoder().decode(Failure.self, from: data)
            throw UploadError(message: failure?.text ?? "The server answered \(status).")
        }
        return try JSONDecoder().decode(T.self, from: data)
    }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest) async -> URLRequest? {
        nil
    }
}
