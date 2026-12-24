import Foundation

/// The calendar's month and its posts, fetched again while the Calendar tab is on screen.
@MainActor
final class CalendarModel: ObservableObject {
    /// The first day of the month shown in the grid.
    @Published private(set) var month = CalendarModel.thisMonth
    /// The day last tapped in the grid.
    @Published private(set) var picked: Date?
    @Published private(set) var posts: [CalendarPost] = []
    @Published private(set) var loading = true
    @Published private(set) var error: String?
    @Published private(set) var total: Int?
    @Published private(set) var last: Date?
    /// Draft pictures by draft id.
    @Published private(set) var pictures: [String: String] = [:]
    /// Why each failed post did not go out, by post id.
    @Published private(set) var reasons: [String: String] = [:]

    private var key = ""
    private var brandID = ""

    static var thisMonth: Date { start(ofMonth: Date()) }

    static func start(ofMonth date: Date) -> Date {
        Calendar.current.dateInterval(of: .month, for: date)?.start ?? date
    }

    var isThisMonth: Bool { month == Self.thisMonth }

    /// The agenda's first day: today (or an earlier day tapped this month), else the month's first.
    var firstDay: Date {
        guard isThisMonth else { return month }
        let today = Calendar.current.startOfDay(for: Date())
        return min(picked ?? today, today)
    }

    /// Where the agenda stops: a past month shows only itself, and nothing else has an end.
    var end: Date? {
        month < Self.thisMonth ? Calendar.current.date(byAdding: .month, value: 1, to: month) : nil
    }

    func step(_ months: Int) {
        guard let next = Calendar.current.date(byAdding: .month, value: months, to: month) else { return }
        month = next
        picked = nil
    }

    func pick(_ day: Date) {
        month = Self.start(ofMonth: day)
        picked = Calendar.current.startOfDay(for: day)
    }

    func showToday() {
        month = Self.thisMonth
        picked = nil
    }

    /// The cut behind a post: one that is scheduled or posted and names it.
    static func cut(for post: CalendarPost, in cuts: [ReelCut]) -> ReelCut? {
        cuts.first { $0.postId == post.id && ($0.stage == "scheduled" || $0.stage == "posted") }
    }

    func load(_ api: API, brandID: String, cuts: [ReelCut]) async {
        if brandID != self.brandID {
            self.brandID = brandID
            total = nil
            last = nil
            pictures = [:]
            reasons = [:]
        }
        let key = "\(brandID) \(month.timeIntervalSince1970)"
        if key != self.key {
            self.key = key
            posts = []
            loading = true
            error = nil
        }
        do {
            let found = try await api.calendarPosts(brandID: brandID, from: month, to: end?.addingTimeInterval(-1))
            guard key == self.key else { return }
            posts = found
            // A post that is no longer failed may fail again for another reason.
            for post in found where post.status != "failed" { reasons[post.id] = nil }
            error = nil
            loading = false
            // The extras below only add detail: the posts still show when one of them fails.
            if let count = try? await api.scheduledTotal(brandID: brandID), key == self.key {
                total = count.total
                last = count.last
            }
            let bare = found.contains { $0.status != "published" && pictures[$0.draftId] == nil && Self.cut(for: $0, in: cuts) == nil }
            if bare, let more = try? await api.draftPictures(brandID: brandID), key == self.key {
                pictures.merge(more) { _, new in new }
            }
            for post in found where post.status == "failed" && reasons[post.id] == nil {
                if let why = try? await api.publishError(postID: post.id), key == self.key { reasons[post.id] = why }
            }
        } catch {
            // A refresh stopped because the screen changed is not a failure.
            if Task.isCancelled || (error as? URLError)?.code == .cancelled { return }
            guard key == self.key else { return }
            self.error = error.localizedDescription
            loading = false
        }
    }
}
