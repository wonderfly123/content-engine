import SwiftUI

/// The website's headline tiles (components/analytics/topline-cards.tsx), with the same names.
struct NumbersHeadline: View {
    let topline: NumbersTopline
    let period: NumbersPeriod

    private struct Change {
        let text: String
        /// 1 up, -1 down, 0 about the same.
        let direction: Int
    }

    private struct Tile {
        let label: String
        let value: String
        var note: String?
        var change: Change?
    }

    var body: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8, alignment: .top), count: 2), spacing: 8) {
            ForEach(tiles, id: \.label) { view($0) }
        }
    }

    private func view(_ tile: Tile) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(tile.label).font(.caption).foregroundStyle(.secondary)
            Text(tile.value).font(.title2.weight(.semibold).monospacedDigit()).lineLimit(1).minimumScaleFactor(0.6)
            if let note = tile.note { Text(note).font(.caption2).foregroundStyle(.secondary) }
            if let change = tile.change {
                HStack(alignment: .firstTextBaseline, spacing: 2) {
                    if change.direction != 0 {
                        Image(systemName: change.direction > 0 ? "arrow.up" : "arrow.down").accessibilityHidden(true)
                    }
                    Text(change.text)
                }
                .font(.caption2)
                .foregroundStyle(change.direction > 0 ? Color.green : change.direction < 0 ? Color.red : Color.secondary)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, minHeight: 72, maxHeight: .infinity, alignment: .topLeading)
        .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
        .accessibilityElement(children: .combine)
    }

    private var tiles: [Tile] {
        let now = topline.current
        let followers = now.followers
        let gainedLost: String? = if let gained = followers.gained, let lost = followers.lost {
            "\(gained.formatted()) gained · \(lost.formatted()) lost"
        } else {
            nil
        }
        return [
            Tile(label: "Followers", value: followers.total?.formatted() ?? "—"),
            Tile(label: "Net new followers", value: followers.net.map { $0 > 0 ? "+\($0.formatted())" : $0.formatted() } ?? "—", note: gainedLost),
            Tile(label: "Views", value: now.views?.formatted() ?? "—", change: viewsChange),
            Tile(label: "Shares per 1K views", value: rate(now.sharesPer1kViews)),
            Tile(label: "Saves per 1K views", value: rate(now.savesPer1kViews)),
            Tile(label: "Stayed past 3 sec", value: now.stayedPast3sPct.map { "\(Int($0.rounded()))%" } ?? "—", change: stayedChange),
        ]
    }

    private func rate(_ number: Double?) -> String {
        guard let number else { return "—" }
        return number.formatted(.number.precision(.fractionLength(number >= 10 ? 0 : 1)))
    }

    // As the website's Organic page words them (lib/organic/light-metrics.ts).

    private var viewsChange: Change? {
        guard let before = period.before, let now = topline.current.views, let then = topline.previous?.views, then > 0 else { return nil }
        return change(Double(now - then) / Double(then) * 100, before: before) { "\($0.formatted())%" }
    }

    private var stayedChange: Change? {
        guard let before = period.before, let now = topline.current.stayedPast3sPct, let then = topline.previous?.stayedPast3sPct, then > 0 else { return nil }
        return change(now - then, before: before) { "\($0) \($0 == 1 ? "point" : "points")" }
    }

    /// A change under 1 (percent or point) reads as no change.
    private func change(_ amount: Double, before: String, unit: (Int) -> String) -> Change {
        if abs(amount) < 1 { return Change(text: "About the same as the \(before)", direction: 0) }
        let word = amount > 0 ? "Up" : "Down"
        return Change(text: "\(word) \(unit(Int(abs(amount).rounded()))) vs \(before)", direction: amount > 0 ? 1 : -1)
    }
}
