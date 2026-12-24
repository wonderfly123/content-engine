import SwiftUI

/// The small month above the agenda: a dot on each day with posts (a count when more than one).
/// A hollow dot is a day with only planned cuts. Swipe or use the arrows to change month.
struct MonthGrid: View {
    let month: Date
    let picked: Date?
    let counts: [Date: (posts: Int, all: Int)]
    let step: (Int) -> Void
    let pick: (Date) -> Void

    /// The month's days, after the blanks before its first (weeks start on Sunday, as on the website).
    private var cells: [Date?] {
        let calendar = Calendar.current
        let blanks = calendar.component(.weekday, from: month) - 1
        let count = calendar.range(of: .day, in: .month, for: month)?.count ?? 30
        return Array(repeating: nil, count: blanks) + (0..<count).map { calendar.date(byAdding: .day, value: $0, to: month) }
    }

    var body: some View {
        VStack(spacing: 4) {
            HStack {
                arrow("chevron.left", "Previous month", -1)
                Spacer()
                Text(month.formatted(.dateTime.month(.wide).year())).font(.headline)
                Spacer()
                arrow("chevron.right", "Next month", 1)
            }
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: 7), spacing: 2) {
                ForEach(Array(Calendar.current.veryShortStandaloneWeekdaySymbols.enumerated()), id: \.offset) { _, name in
                    Text(name).font(.caption2).foregroundStyle(.secondary)
                }
                ForEach(Array(cells.enumerated()), id: \.offset) { _, day in
                    if let day { cell(day) } else { Color.clear.frame(height: 34) }
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 6)
        .contentShape(Rectangle())
        .gesture(DragGesture(minimumDistance: 30).onEnded { drag in
            guard abs(drag.translation.width) > abs(drag.translation.height) else { return }
            step(drag.translation.width < 0 ? 1 : -1)
        })
    }

    private func arrow(_ icon: String, _ label: String, _ months: Int) -> some View {
        Button { step(months) } label: {
            Image(systemName: icon).frame(width: 44, height: 32)
        }
        .accessibilityLabel(label)
    }

    private func cell(_ day: Date) -> some View {
        let today = Calendar.current.isDateInToday(day)
        let count = counts[day]
        return Button { pick(day) } label: {
            VStack(spacing: 1) {
                Text("\(Calendar.current.component(.day, from: day))")
                    .font(.footnote.monospacedDigit().weight(today ? .bold : .regular))
                    .foregroundStyle(today ? Color.white : Color.primary)
                    .frame(width: 24, height: 22)
                    .background(today ? Color.orange : Color.clear, in: Capsule())
                    .overlay { if picked == day { Capsule().stroke(.orange, lineWidth: 1.5) } }
                mark(count).frame(height: 10)
            }
            .frame(maxWidth: .infinity, minHeight: 34)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(day.formatted(.dateTime.weekday(.wide).month(.wide).day()))
        .accessibilityValue(count.map { "Posts: \($0.posts), planned: \($0.all - $0.posts)" } ?? "Nothing")
    }

    @ViewBuilder private func mark(_ count: (posts: Int, all: Int)?) -> some View {
        if let count {
            HStack(spacing: 2) {
                if count.posts > 0 {
                    Circle().fill(.orange).frame(width: 5, height: 5)
                } else {
                    Circle().stroke(.orange, lineWidth: 1).frame(width: 5, height: 5)
                }
                if count.all > 1 { Text("\(count.all)").font(.system(size: 9)).foregroundStyle(.secondary) }
            }
        }
    }
}
