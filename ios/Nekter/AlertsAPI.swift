import Foundation

/// One line of the website's alerts list (GET /api/alerts, lib/alerts/system-alerts.ts). The server keeps no
/// read or dismissed state: an alert stays until what it is about is put right or grows old.
struct SystemAlert: Decodable, Identifiable, Hashable {
    let id: String
    /// job_failed, channel_disconnected, post_failed, edit_failed, clip_not_shrunk or tagging_failed.
    let kind: String
    let title: String
    let detail: String
    /// The post, chat, job or file it is about.
    let entityId: String
    let channel: String?
    let at: String

    var date: Date? { serverDate(at) }

    var symbol: String {
        switch kind {
        case "job_failed": "arrow.clockwise"
        case "channel_disconnected": "powerplug"
        case "post_failed": "xmark.circle"
        default: "exclamationmark.triangle"
        }
    }
}

extension API {
    /// One brand's alerts, newest first.
    func alerts(brandID: String) async throws -> [SystemAlert] {
        struct Found: Decodable { let alerts: [SystemAlert] }
        let res: Found = try await send("GET", "api/alerts", query: ["brandId": brandID])
        return res.alerts
    }
}
