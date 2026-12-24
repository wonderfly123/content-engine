import SwiftUI

/// The brands this person can see, shared by the tabs. Which one is picked lives in "brandID".
@MainActor
final class BrandStore: ObservableObject {
    @Published private(set) var brands: [Brand] = []
    @Published private(set) var loaded = false
    @Published private(set) var error: String?

    /// The picked brand, or the first one when the pick is unknown.
    func brand(_ id: String) -> Brand? { brands.first { $0.id == id } ?? brands.first }

    func load(_ api: API) async {
        defer { loaded = true }
        do {
            brands = try await api.brands()
            error = nil
            let stored = UserDefaults.standard.string(forKey: "brandID") ?? ""
            if let pick = brand(stored), pick.id != stored { UserDefaults.standard.set(pick.id, forKey: "brandID") }
        } catch {
            // A refresh stopped because the screen changed is not a failure.
            if Task.isCancelled || (error as? URLError)?.code == .cancelled { return }
            self.error = error.localizedDescription
        }
    }
}

/// Signed in: the review pipeline first, the calendar, the library, the numbers, then chats when the brand has them.
struct HomeView: View {
    enum Tab { case review, calendar, library, numbers, chats }

    @EnvironmentObject private var auth: AuthStore
    @AppStorage("brandID") private var brandID = ""
    @StateObject private var store = BrandStore()
    /// The cuts, shared by Review and the calendar.
    @StateObject private var reviews = ReviewModel()
    /// Kept here so library uploads carry on while another tab is up.
    @StateObject private var uploads = LibraryUploader()
    @State private var tab = Tab.review
    /// A post picked somewhere else, for the calendar to open.
    @State private var postToOpen: String?

    private var api: API { API(token: { [auth] in await auth.token() }) }
    private var hasChats: Bool { store.brand(brandID).map { $0.chatsEnabled ?? true } ?? false }

    var body: some View {
        TabView(selection: $tab) {
            ReviewView(store: store, model: reviews, visible: tab == .review) { post in
                postToOpen = post
                tab = .calendar
            }
                .tabItem { Label("Review", systemImage: "play.rectangle.on.rectangle") }
                // What waits in Review and in Final review.
                .badge(reviews.cuts.listed(on: .cuts).count + reviews.cuts.listed(on: .final).count)
                .tag(Tab.review)
            CalendarScreen(store: store, reviews: reviews, visible: tab == .calendar, postToOpen: $postToOpen)
                .tabItem { Label("Calendar", systemImage: "calendar") }
                .tag(Tab.calendar)
            LibraryView(store: store, uploads: uploads)
                .tabItem { Label("Library", systemImage: "photo.on.rectangle") }
                .tag(Tab.library)
            NumbersView(store: store)
                .tabItem { Label("Numbers", systemImage: "chart.bar") }
                .tag(Tab.numbers)
            if hasChats {
                ChatsView(store: store)
                    .tabItem { Label("Chats", systemImage: "bubble.left.and.bubble.right") }
                    .tag(Tab.chats)
            }
        }
        .tint(.orange)
        .task { await store.load(api) }
        // So the badge is the picked brand's even when the pick was made away from Review.
        .task(id: store.brand(brandID)?.slug) {
            if let slug = store.brand(brandID)?.slug { await reviews.load(api, slug: slug) }
        }
        .onChange(of: hasChats) { if !hasChats && tab == .chats { tab = .review } }
    }
}

/// Brand picker, who is signed in, and sign out.
struct AccountMenu: View {
    @EnvironmentObject private var auth: AuthStore
    @ObservedObject var store: BrandStore
    @AppStorage("brandID") private var brandID = ""

    var body: some View {
        Menu {
            if store.brands.count > 1 {
                Picker("Brand", selection: $brandID) {
                    ForEach(store.brands) { Text($0.name).tag($0.id) }
                }
            }
            if let email = auth.session?.email { Text(email) }
            Button("Sign out", role: .destructive) { auth.signOut() }
        } label: {
            Image(systemName: "person.crop.circle")
        }
        .accessibilityLabel("Account")
    }
}
