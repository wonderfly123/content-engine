import Foundation

// Who can be invited or tagged (app/api/reels/collab). Read only.

/// A saved Instagram account of the cut's brand.
struct CollabAccount: Decodable, Identifiable {
    let handle: String
    let displayName: String?
    let followers: Int?
    var id: String { handle }

    var detail: String {
        [displayName, followers.map { "\($0.formatted(.number.notation(.compactName))) followers" }]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

/// An account from the cut's footage, and why it is offered.
struct CollabSuggestion: Decodable, Identifiable {
    let handle: String
    let reason: String
    var id: String { handle }

    /// The others are an event's own accounts, which include the client's.
    var isPersonOnScreen: Bool { reason.hasPrefix("On screen · ") }
}

extension API {
    /// Suggestions are extras: none when the server cannot give them, as on the website.
    func collabSuggestions(ref: String) async -> [CollabSuggestion] {
        struct List: Decodable { let suggestions: [CollabSuggestion] }
        let res: List? = try? await send("GET", "api/reels/collab/suggestions", query: ["ref": ref])
        return res?.suggestions ?? []
    }

    /// Saved accounts whose username or name starts with `q`; with no `q`, the latest ones.
    func collabAccounts(ref: String, q: String) async -> [CollabAccount] {
        struct List: Decodable { let accounts: [CollabAccount] }
        let res: List? = try? await send("GET", "api/reels/collab/accounts", query: ["ref": ref, "q": q])
        return res?.accounts ?? []
    }
}
