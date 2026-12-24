import Foundation

/// The Numbers screen's three answers. Each arrives when it is ready, and one that fails leaves the others up.
@MainActor
final class NumbersModel: ObservableObject {
    @Published private(set) var topline: NumbersTopline?
    @Published private(set) var trends: NumbersTrends?
    @Published private(set) var posts: [NumbersPost]?
    @Published private(set) var errors: [String] = []
    @Published private(set) var loading = false
    @Published private(set) var refreshing = false
    @Published private(set) var refreshError: String?

    private var query: NumbersQuery?
    /// Goes up with every load, so a late answer is dropped.
    private var turn = 0

    func load(_ next: NumbersQuery, api: API) async {
        if next != query {
            if next.brandID != query?.brandID { refreshError = nil }
            topline = nil
            trends = nil
            posts = nil
        }
        errors = []
        query = next
        turn += 1
        let mine = turn
        loading = true
        async let first: Void = part(mine, { try await api.topline(next) }) { self.topline = $0 }
        async let second: Void = part(mine, { try await api.trends(next) }) { self.trends = $0 }
        async let third: Void = part(mine, { try await api.numbersPosts(next) }) { self.posts = $0 }
        _ = await (first, second, third)
        guard mine == turn else { return }
        loading = false
    }

    private func part<T: Sendable>(_ mine: Int, _ get: () async throws -> T, _ keep: @MainActor (T) -> Void) async {
        do {
            let found = try await get()
            guard mine == turn else { return }
            keep(found)
        } catch {
            guard mine == turn, !Task.isCancelled, (error as? URLError)?.code != .cancelled else { return }
            note(error.localizedDescription)
        }
    }

    private func note(_ text: String) {
        if !errors.contains(text) { errors.append(text) }
    }

    func retry(_ api: API) async {
        guard let query else { return }
        await load(query, api: api)
    }

    /// Asks the server to pull fresh numbers, then reads them.
    func refresh(brandID: String, api: API) async {
        guard !refreshing else { return }
        refreshing = true
        refreshError = nil
        do {
            try await api.refreshNumbers(brandID: brandID)
            if query?.brandID == brandID { await retry(api) }
        } catch {
            if query?.brandID == brandID { refreshError = error.localizedDescription }
        }
        refreshing = false
    }
}
