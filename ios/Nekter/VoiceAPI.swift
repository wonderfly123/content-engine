import Foundation

/// A take's way to the server (app/api/reels/voice, then accept).
extension API {
    /// What a voice-over is recorded as: AAC in an .m4a.
    static let voiceContentType = "audio/mp4"

    private struct VoiceLink: Decodable { let uploadUrl: String; let uploadHeaders: [String: String]? }

    /// Sends a cloud cut's take straight to storage: the app gives a one-hour link for it. The accept that
    /// follows says voice=1 and carries no audio.
    func uploadVoice(ref: String, recording: Data) async throws {
        let link: VoiceLink = try await send("POST", "api/reels/voice", body: ["ref": ref, "contentType": Self.voiceContentType, "sizeBytes": recording.count])
        guard let url = URL(string: link.uploadUrl) else { throw UploadError(message: "The server gave no place to send your recording.") }
        var req = URLRequest(url: url, timeoutInterval: 300)
        req.httpMethod = "PUT"
        for (name, value) in link.uploadHeaders ?? [:] { req.setValue(value, forHTTPHeaderField: name) }
        let res = try? await URLSession.shared.upload(for: req, from: recording).1
        guard let http = res as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw UploadError(message: "Your recording could not be uploaded. Try again.")
        }
    }

    func saveVoiceScript(ref: String, script: String) async throws {
        struct Done: Decodable { init(from decoder: Decoder) throws {} }
        let _: Done = try await send("PATCH", "api/reels", body: ["ref": ref, "action": "save_voice_script", "voiceScript": script])
    }
}
