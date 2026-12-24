import SwiftUI

/// The brand's organic numbers for a period, as the website's Analytics page shows them.
struct NumbersView: View {
    @EnvironmentObject private var auth: AuthStore
    @ObservedObject var store: BrandStore
    @AppStorage("brandID") private var brandID = ""
    @StateObject private var model = NumbersModel()
    @State private var channel = NumbersChannel.instagram
    @State private var period = NumbersPeriod.month
    @State private var path: [NumbersPost] = []

    private var api: API { API(token: { [auth] in await auth.token() }) }
    private var brand: Brand? { store.brand(brandID) }
    private var query: NumbersQuery? {
        brand.map { NumbersQuery(brandID: $0.id, channel: channel, period: period) }
    }
    private var channels: [NumbersChannel] {
        let enabled = model.topline?.enabledChannels
        return NumbersChannel.allCases.filter { enabled?.contains($0.rawValue) ?? true }
    }

    var body: some View {
        NavigationStack(path: $path) {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 16) {
                    if brand != nil {
                        controls
                        problems
                        content
                    } else if let error = store.error {
                        NumbersProblem(text: error) { await store.load(api) }
                    } else if store.loaded {
                        Text("No brand yet. Finish setting up a brand on the website, then pull to refresh.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 48)
                    } else {
                        ProgressView().frame(maxWidth: .infinity).padding(.vertical, 48)
                    }
                }
                .padding(16)
            }
            .refreshable {
                await store.load(api)
                await model.retry(api)
            }
            .navigationTitle(brand?.name ?? "Numbers")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { AccountMenu(store: store) }
            }
            .navigationDestination(for: NumbersPost.self) { NumbersPostView(post: $0, api: api) }
        }
        .task(id: query) {
            if let query { await model.load(query, api: api) }
        }
        .onChange(of: brandID) {
            path = []
            channel = .instagram
        }
    }

    @ViewBuilder private var controls: some View {
        if channels.count > 1 {
            Picker("Channel", selection: $channel) {
                ForEach(channels, id: \.self) { Text($0.label).tag($0) }
            }
            .pickerStyle(.segmented)
        }
        Picker("Period", selection: $period) {
            ForEach(NumbersPeriod.allCases, id: \.self) { Text($0.label).tag($0) }
        }
        .pickerStyle(.segmented)
        HStack {
            Text(synced).font(.footnote).foregroundStyle(.secondary)
            Spacer()
            // Pulling fresh numbers is a write to the server, so a Viewer does not get the button.
            if let brand, brand.canEdit {
                Button {
                    Task { await model.refresh(brandID: brand.id, api: api) }
                } label: {
                    HStack(spacing: 6) {
                        if model.refreshing { ProgressView() }
                        Text(model.refreshing ? "Refreshing…" : "Refresh numbers")
                    }
                }
                .font(.footnote)
                .buttonStyle(.bordered)
                .disabled(model.refreshing)
            }
        }
        if let error = model.refreshError { Text(error).font(.footnote).foregroundStyle(.red) }
    }

    /// When the numbers were last pulled from Instagram or Facebook, not when this screen loaded.
    private var synced: String {
        guard let trends = model.trends else { return "Last synced: —" }
        let when = trends.lastSyncedAt.flatMap(serverDate)?.formatted(date: .abbreviated, time: .shortened)
        return "Last synced: \(when ?? "never")"
    }

    @ViewBuilder private var problems: some View {
        if !model.errors.isEmpty {
            NumbersProblem(text: model.errors.joined(separator: "\n")) { await model.retry(api) }
        }
    }

    @ViewBuilder private var content: some View {
        if let topline = model.topline { NumbersHeadline(topline: topline, period: period) }
        if let trends = model.trends { NumbersTrendChart(trends: trends, channel: channel) }
        if let posts = model.posts { NumbersPosts(posts: posts) }
        if model.loading && (model.topline == nil || model.trends == nil || model.posts == nil) {
            ProgressView("Loading numbers").frame(maxWidth: .infinity).padding(.vertical, 24)
        }
    }
}

/// The server's own words, and a way to ask again.
struct NumbersProblem: View {
    let text: String
    let retry: () async -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(text).font(.footnote).foregroundStyle(.red)
            Button("Try again") { Task { await retry() } }.buttonStyle(.bordered)
        }
    }
}
