import Foundation

/// The picked brand's cuts, fetched again while the Review or Calendar tab is on screen.
@MainActor
final class ReviewModel: ObservableObject {
    @Published private(set) var cuts: [ReelCut] = []
    @Published private(set) var loading = true
    @Published private(set) var error: String?
    /// What the last action did, shown above the list for a few seconds.
    @Published var notice: String?
    /// A change that did not reach the server; stays until the next action or brand.
    @Published var saveError: String?

    private var slug: String?

    /// Sooner while something is being made, so it shows soon after it lands.
    var refreshSeconds: Double {
        cuts.contains { $0.rendering != nil || $0.finishing == true || !($0.preparing ?? []).isEmpty } ? 5 : 15
    }

    /// Puts a cut a save returned in place of the old one, ahead of the next fetch.
    func replace(_ cut: ReelCut) {
        if let index = cuts.firstIndex(where: { $0.ref == cut.ref }) { cuts[index] = cut }
    }

    func load(_ api: API, slug: String) async {
        if slug != self.slug {
            self.slug = slug
            cuts = []
            loading = true
            error = nil
            notice = nil
            saveError = nil
        }
        do {
            let found = try await api.cuts(brandSlug: slug)
            guard slug == self.slug else { return }
            cuts = found
            error = nil
            loading = false
        } catch {
            // A refresh stopped because the screen changed is not a failure.
            if Task.isCancelled || (error as? URLError)?.code == .cancelled { return }
            guard slug == self.slug else { return }
            self.error = error.localizedDescription
            loading = false
        }
    }
}
