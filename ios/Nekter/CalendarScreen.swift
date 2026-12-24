import SwiftUI

enum CalendarRoute: Hashable {
    case post(String)
    case planned(String)
}

/// The calendar: a small month to find a day, and under it the posts day by day.
struct CalendarScreen: View {
    @EnvironmentObject private var auth: AuthStore
    @Environment(\.scenePhase) private var scenePhase
    @ObservedObject var store: BrandStore
    /// The same cuts the Review tab shows.
    @ObservedObject var reviews: ReviewModel
    /// Whether the Calendar tab is the one on screen.
    let visible: Bool
    /// A post picked somewhere else (an alert), to open here.
    @Binding var postToOpen: String?
    @AppStorage("brandID") private var brandID = ""
    @StateObject private var model = CalendarModel()
    @State private var path: [CalendarRoute] = []
    @State private var notice: String?
    @State private var target: Date?

    private var api: API { API(token: { [auth] in await auth.token() }) }
    private var brand: Brand? { store.brand(brandID) }

    private struct PollKey: Equatable { let brand: String?; let month: Date; let live: Bool }

    var body: some View {
        NavigationStack(path: $path) {
            screen
                .navigationTitle(brand?.name ?? "Calendar")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) { AccountMenu(store: store) }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Today") {
                            model.showToday()
                            target = Calendar.current.startOfDay(for: Date())
                        }
                    }
                }
                .navigationDestination(for: CalendarRoute.self) { route in
                    if let brand {
                        CalendarEntryView(model: model, reviews: reviews, route: route, brand: brand, api: api, done: finish, moved: moved, saved: saved, close: { path = [] })
                    }
                }
        }
        .task(id: PollKey(brand: brand?.id, month: model.month, live: visible && scenePhase == .active)) { await poll() }
        .task(id: postToOpen) { await openPicked() }
        .task(id: notice) {
            guard notice != nil else { return }
            try? await Task.sleep(for: .seconds(5))
            if !Task.isCancelled { notice = nil }
        }
        .onChange(of: brandID) {
            path = []
            notice = nil
            model.showToday()
        }
    }

    private var screen: some View {
        let entries = entries()
        let days = days(entries)
        return VStack(spacing: 0) {
            MonthGrid(
                month: model.month,
                picked: model.picked,
                counts: entries.mapValues { (posts: $0.filter { if case .post = $0 { return true } else { return false } }.count, all: $0.count) },
                step: { model.step($0) },
                pick: { day in
                    model.pick(day)
                    target = Calendar.current.startOfDay(for: day)
                })
            Divider()
            agenda(entries, days)
        }
    }

    private func agenda(_ entries: [Date: [CalendarEntry]], _ days: [Date]) -> some View {
        ScrollViewReader { scroller in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0, pinnedViews: .sectionHeaders) {
                    messages
                    ForEach(days, id: \.self) { day in
                        Section {
                            if let list = entries[day] {
                                ForEach(list) { entry in row(entry) }
                            } else if !model.loading {
                                Text("Nothing is scheduled on this day.")
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                                    .padding(.horizontal, 16)
                                    .padding(.vertical, 12)
                            }
                        } header: {
                            Text(dayName(day))
                                .font(.subheadline.weight(.semibold))
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, 16)
                                .padding(.vertical, 8)
                                .background(.bar)
                        }
                    }
                    if let empty = emptyLine(entries) {
                        Text(empty)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: .infinity)
                            .padding(32)
                    }
                }
            }
            .refreshable { await refresh() }
            // Waits for the tapped day to be on the list, which can take a fetch after a month change.
            .onChange(of: target) { scroll(scroller, days) }
            .onChange(of: model.loading) { scroll(scroller, days) }
        }
    }

    private func scroll(_ scroller: ScrollViewProxy, _ days: [Date]) {
        guard let day = target, !model.loading else { return }
        Task { @MainActor in
            await Task.yield()
            withAnimation { scroller.scrollTo(day, anchor: .top) }
            target = nil
        }
    }

    @ViewBuilder private var messages: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let line = summary { Text(line).font(.footnote).foregroundStyle(.secondary) }
            if let notice {
                Text(notice)
                    .font(.subheadline)
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(.green.opacity(0.15), in: RoundedRectangle(cornerRadius: 12))
            }
            if let error = model.error ?? reviews.error ?? store.error { Text(error).font(.footnote).foregroundStyle(.red) }
            if let error = reviews.saveError { Text(error).font(.footnote).foregroundStyle(.red) }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
    }

    @ViewBuilder private func row(_ entry: CalendarEntry) -> some View {
        switch entry {
        case .post(let post, _):
            NavigationLink(value: CalendarRoute.post(post.id)) {
                AgendaRow(entry: entry, picture: model.pictures[post.draftId], reason: model.reasons[post.id], api: api)
            }
            .buttonStyle(.plain)
        case .planned(let cut, _):
            if cut.canOpen {
                NavigationLink(value: CalendarRoute.planned(cut.ref)) { AgendaRow(entry: entry, api: api) }
                    .buttonStyle(.plain)
            } else {
                AgendaRow(entry: entry, api: api)
            }
        }
        Divider().padding(.leading, 72)
    }

    /// Posts and planned cuts by the day they fall on, each day in time order.
    private func entries() -> [Date: [CalendarEntry]] {
        var all = model.posts.map { CalendarEntry.post($0, CalendarModel.cut(for: $0, in: reviews.cuts)) }
        for cut in reviews.cuts {
            guard let date = cut.plannedAt, date >= model.month, model.end.map({ date < $0 }) ?? true else { continue }
            all.append(.planned(cut, date))
        }
        return Dictionary(grouping: all.sorted { ($0.date, $0.id) < ($1.date, $1.id) }) { Calendar.current.startOfDay(for: $0.date) }
    }

    /// The days listed: those with something on them, plus today and the tapped day.
    private func days(_ entries: [Date: [CalendarEntry]]) -> [Date] {
        if model.loading { return [] }
        var days = Set(entries.keys)
        if model.isThisMonth { days.insert(Calendar.current.startOfDay(for: Date())) }
        if let picked = model.picked { days.insert(picked) }
        return days.filter { $0 >= model.firstDay }.sorted()
    }

    private func dayName(_ day: Date) -> String {
        if Calendar.current.isDateInToday(day) { return "Today" }
        if Calendar.current.isDateInTomorrow(day) { return "Tomorrow" }
        let thisYear = Calendar.current.isDate(day, equalTo: Date(), toGranularity: .year)
        let style = Date.FormatStyle.dateTime.weekday(.abbreviated).month(.abbreviated).day()
        return day.formatted(thisYear ? style : style.year())
    }

    private var summary: String? {
        guard let total = model.total else { return nil }
        if total <= 0 { return "Nothing scheduled" }
        guard let last = model.last else { return "\(total) scheduled" }
        let far = last.timeIntervalSinceNow > 365 * 86_400
        let style = Date.FormatStyle.dateTime.month(.abbreviated).day()
        return "\(total) scheduled · through \(last.formatted(far ? style.year() : style))"
    }

    private func emptyLine(_ entries: [Date: [CalendarEntry]]) -> String? {
        if store.loaded && brand == nil {
            return store.error == nil ? "No brand yet. Finish setting up a brand on the website, then pull to refresh." : nil
        }
        if model.loading { return "Loading posts…" }
        if model.error != nil || entries.keys.contains(where: { $0 >= model.firstDay }) { return nil }
        if model.end != nil { return "Nothing was scheduled or posted this month." }
        return "Nothing is scheduled from here on."
    }

    private func poll() async {
        guard visible, scenePhase == .active, brand != nil else { return }
        while !Task.isCancelled {
            await load()
            try? await Task.sleep(for: .seconds(15))
        }
    }

    private func load() async {
        guard let brand else { return }
        if let slug = brand.slug { await reviews.load(api, slug: slug) }
        await model.load(api, brandID: brand.id, cuts: reviews.cuts)
    }

    private func refresh() async {
        await store.load(api)
        await load()
    }

    /// Goes to the picked post's month and opens it.
    private func openPicked() async {
        guard let id = postToOpen, brand != nil else { return }
        path = []
        do {
            if let date = try await api.postState(id).date {
                model.pick(date)
                await load()
                if model.posts.contains(where: { $0.id == id }) {
                    path = [.post(id)]
                } else {
                    notice = "That post is not on the calendar any more."
                }
            }
        } catch {
            if !Task.isCancelled { notice = error.localizedDescription }
        }
        if !Task.isCancelled { postToOpen = nil }
    }

    /// After an action that changed a cut: back to the calendar, fetched again.
    private func finish(_ text: String) async {
        // Closed first, so the open screen does not redraw halfway through the fetch.
        path = []
        await load()
        reviews.saveError = nil
        notice = text
    }

    /// A cut was changed on its screen, which stays open: the calendar is fetched again, on the post's day.
    private func saved(_ cut: ReelCut) async {
        if let date = cut.scheduledDate { model.pick(date) }
        await load()
        if let date = cut.scheduledDate { target = Calendar.current.startOfDay(for: date) }
    }

    /// A post got a new time: back to the calendar, on its new day.
    private func moved(_ date: Date) async {
        path = []
        model.pick(date)
        await load()
        notice = "Moved to \(date.formatted(date: .abbreviated, time: .shortened))."
        target = Calendar.current.startOfDay(for: date)
    }
}
