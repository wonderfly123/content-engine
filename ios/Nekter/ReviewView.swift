import SwiftUI

enum ReviewRoute: Hashable {
    case cut(String, ReviewPage)
    case draft(String)
    case claudeQueue
}

/// "Review and edit" and "Final review", as on the website: one tile per cut, grouped by job.
/// Scheduled cuts have their own segment, one grid in the order they post.
struct ReviewView: View {
    @EnvironmentObject private var auth: AuthStore
    @Environment(\.scenePhase) private var scenePhase
    @ObservedObject var store: BrandStore
    @ObservedObject var model: ReviewModel
    /// Whether the Review tab is the one on screen.
    let visible: Bool
    /// Opens a post on the calendar.
    let openPost: (String) -> Void
    @StateObject private var drafts = DraftsModel()
    @StateObject private var alerts = AlertsModel()
    @State private var showingAlerts = false
    /// The post picked in the alerts, opened once their sheet has closed.
    @State private var pickedPost: String?
    @AppStorage("brandID") private var brandID = ""
    @State private var page = ReviewPage.cuts
    @State private var path: [ReviewRoute] = []

    private var api: API { API(token: { [auth] in await auth.token() }) }
    private var brand: Brand? { store.brand(brandID) }

    private struct PollKey: Equatable { let slug: String?; let live: Bool }

    var body: some View {
        NavigationStack(path: $path) {
            list
                .navigationTitle(brand?.name ?? "Review")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) { AccountMenu(store: store) }
                    ToolbarItem(placement: .topBarTrailing) {
                        AlertsBell(count: alerts.alerts.count) { showingAlerts = true }
                            .disabled(brand == nil)
                    }
                }
                .navigationDestination(for: ReviewRoute.self) { route in
                    switch route {
                    case .claudeQueue:
                        ClaudeQueueView(model: model)
                    case .cut(let ref, let from):
                        if let brand {
                            CutDetailView(model: model, ref: ref, page: from, brand: brand, api: api, done: finish, close: { path = [] })
                        }
                    case .draft(let id):
                        if let brand {
                            DraftDetailView(model: drafts, id: id, brand: brand, api: api, done: finish, close: { path = [] })
                        }
                    }
                }
        }
        .task(id: PollKey(slug: brand?.slug, live: visible && scenePhase == .active)) { await poll() }
        .task(id: PollKey(slug: brand?.id, live: visible && scenePhase == .active)) { await pollAlerts() }
        .sheet(isPresented: $showingAlerts, onDismiss: {
            if let post = pickedPost { openPost(post) }
            pickedPost = nil
        }) {
            if let brand {
                AlertsSheet(model: alerts, brand: brand, api: api) { pickedPost = $0 }
            }
        }
        .task(id: model.notice) {
            guard model.notice != nil else { return }
            try? await Task.sleep(for: .seconds(5))
            if !Task.isCancelled { model.notice = nil }
        }
        .onChange(of: brandID) { path = [] }
    }

    private var list: some View {
        let shown = model.cuts.listed(on: page)
        let jobs = Set(shown.map(\.job)).sorted { $0.localizedCompare($1) == .orderedAscending }
        let queued = model.cuts.listed(on: .claude).count
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 16) {
                Picker("Stage", selection: $page) {
                    // Short names: three segments with counts have to fit a phone's width.
                    Text("Review · \(model.cuts.listed(on: .cuts).count)").tag(ReviewPage.cuts)
                    Text("Final · \(model.cuts.listed(on: .final).count)").tag(ReviewPage.final)
                    Text("Scheduled · \(model.cuts.listed(on: .scheduled).count)").tag(ReviewPage.scheduled)
                }
                .pickerStyle(.segmented)

                if page == .cuts && queued > 0 {
                    NavigationLink(value: ReviewRoute.claudeQueue) {
                        Text("\(queued) in the Claude queue").font(.subheadline).underline()
                    }
                    .foregroundStyle(.secondary)
                }
                if let notice = model.notice {
                    Text(notice)
                        .font(.subheadline)
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(.green.opacity(0.15), in: RoundedRectangle(cornerRadius: 12))
                }
                if let error = model.error ?? store.error { Text(error).font(.footnote).foregroundStyle(.red) }
                if let error = model.saveError { Text(error).font(.footnote).foregroundStyle(.red) }

                if let empty = emptyLine(shown) {
                    Text(empty)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 48)
                }

                if page == .scheduled {
                    grid(shown)
                } else {
                    ForEach(jobs, id: \.self) { job in
                        Text(humanizeJob(job)).font(.headline)
                        grid(shown.filter { $0.job == job })
                    }
                }
                if page == .cuts { DraftsSection(model: drafts) }
            }
            .padding(16)
        }
        .refreshable { await refresh() }
    }

    private func grid(_ cuts: [ReelCut]) -> some View {
        LazyVGrid(columns: [GridItem(.flexible(), spacing: 12), GridItem(.flexible())], alignment: .leading, spacing: 16) {
            ForEach(cuts) { cut in
                if cut.canOpen {
                    NavigationLink(value: ReviewRoute.cut(cut.ref, page)) { CutTile(cut: cut, api: api) }
                        .buttonStyle(.plain)
                } else {
                    CutTile(cut: cut, api: api)
                }
            }
        }
    }

    private func emptyLine(_ shown: [ReelCut]) -> String? {
        if !shown.isEmpty || (page == .cuts && !drafts.drafts.isEmpty) { return nil }
        if store.loaded && brand == nil {
            return store.error == nil ? "No brand yet. Finish setting up a brand on the website, then pull to refresh." : nil
        }
        if let brand, brand.slug == nil { return "This brand's cuts can't be listed. Pull to refresh." }
        if !store.loaded || model.loading { return "Loading cuts…" }
        if model.error != nil { return nil }
        return "Nothing here for \(brand?.name ?? "this brand") yet. Cuts and posts show up here when they are sent for review."
    }

    private func poll() async {
        guard visible, scenePhase == .active, let slug = brand?.slug else { return }
        while !Task.isCancelled {
            await model.load(api, slug: slug)
            if let id = brand?.id { await drafts.load(api, brandID: id) }
            try? await Task.sleep(for: .seconds(model.refreshSeconds))
        }
    }

    private func pollAlerts() async {
        guard visible, scenePhase == .active, let id = brand?.id else { return }
        while !Task.isCancelled {
            await alerts.load(api, brandID: id)
            try? await Task.sleep(for: .seconds(60))
        }
    }

    private func refresh() async {
        await store.load(api)
        if let id = brand?.id { await alerts.load(api, brandID: id) }
        if let slug = brand?.slug { await model.load(api, slug: slug) }
        if let id = brand?.id { await drafts.load(api, brandID: id) }
    }

    /// After an action that changed a cut: back to the list, with the list fetched again.
    private func finish(_ notice: String) async {
        if let slug = brand?.slug { await model.load(api, slug: slug) }
        if let id = brand?.id { await drafts.load(api, brandID: id) }
        model.saveError = nil
        model.notice = notice
        path = []
    }
}

/// Cuts sent back from the first review; each opens to read until a new version comes in.
struct ClaudeQueueView: View {
    @ObservedObject var model: ReviewModel

    var body: some View {
        let cuts = model.cuts.listed(on: .claude)
        Group {
            if cuts.isEmpty {
                ContentUnavailableView("Nothing in the Claude queue.", systemImage: "tray")
            } else {
                List(cuts) { cut in
                    NavigationLink(value: ReviewRoute.cut(cut.ref, .claude)) { row(cut) }
                }
                .listStyle(.plain)
            }
        }
        .navigationTitle("Claude queue")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func row(_ cut: ReelCut) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(cut.title).font(.headline)
            Text("\(humanizeJob(cut.job)) · \(cut.subtitle)").font(.caption).foregroundStyle(.secondary)
            if let note = cut.note, !note.isEmpty { Text(note).font(.subheadline) }
            ForEach(Array((cut.clipNotes ?? []).enumerated()), id: \.offset) { _, pinned in
                Text("\(pinned.label.map { "\($0): " } ?? "")\(pinned.text ?? "")").font(.subheadline)
            }
            if cut.queueNote.isEmpty { Text("No note.").font(.subheadline).foregroundStyle(.secondary) }
        }
        .padding(.vertical, 4)
    }
}
