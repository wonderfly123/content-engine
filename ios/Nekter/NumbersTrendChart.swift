import Charts
import SwiftUI

/// The website's three trend charts, one at a time (components/analytics/trend-charts.tsx).
struct NumbersTrendChart: View {
    let trends: NumbersTrends
    let channel: NumbersChannel

    private enum Metric: String, CaseIterable {
        case views = "Views", engagement = "Engagement", followers = "New followers"
    }

    private struct Point: Identifiable {
        let day: Date
        let value: Double
        var id: Date { day }
    }

    @State private var metric = Metric.views

    var body: some View {
        let points = self.points
        VStack(alignment: .leading, spacing: 8) {
            Text("Trend").font(.headline)
            Picker("Chart", selection: $metric) {
                ForEach(Metric.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }
            .pickerStyle(.segmented)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.subheadline.weight(.semibold))
                Text(explanation(points)).font(.caption).foregroundStyle(.secondary)
            }
            if points.isEmpty {
                Text(emptyLine)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity, minHeight: 180)
            } else {
                chart(points).frame(height: 180)
            }
        }
    }

    private func chart(_ points: [Point]) -> some View {
        Chart(points) { point in
            // Lines, as on the website: single-day bars would be hairlines over "All time".
            if metric == .views {
                AreaMark(x: .value("Date", point.day, unit: .day), y: .value(metric.rawValue, point.value))
                    .opacity(0.2)
                    .accessibilityHidden(true)
            }
            LineMark(x: .value("Date", point.day, unit: .day), y: .value(metric.rawValue, point.value))
            PointMark(x: .value("Date", point.day, unit: .day), y: .value(metric.rawValue, point.value))
                .symbolSize(20)
        }
        .foregroundStyle(Color.orange)
        // At least 0 to 10%, as on the website, so a quiet period does not look dramatic.
        .chartYScale(domain: 0...top(points))
        .chartXAxis {
            AxisMarks(values: .automatic(desiredCount: 4)) {
                AxisGridLine()
                AxisValueLabel(format: .dateTime.month(.abbreviated).day())
            }
        }
        .chartYAxis {
            AxisMarks { value in
                AxisGridLine()
                AxisValueLabel {
                    if let number = value.as(Double.self) {
                        Text(metric == .engagement
                             ? number.formatted(.percent.precision(.fractionLength(0)))
                             : number.formatted(.number.notation(.compactName)))
                    }
                }
            }
        }
    }

    private func top(_ points: [Point]) -> Double {
        let most = points.map(\.value).max() ?? 0
        return metric == .engagement ? max(0.1, most * 1.1) : max(1, most * 1.1)
    }

    private var points: [Point] {
        let raw: [(String, Double)] = switch metric {
        case .views: trends.views.map { ($0.date, $0.views) }
        case .engagement: trends.engagement.map { ($0.date, $0.er) }
        case .followers: trends.newFollowers.map { ($0.date, $0.newFollowers) }
        }
        return raw.compactMap { date, value in day(date).map { Point(day: $0, value: value) } }
    }

    /// "2026-12-01" as that day here, not midnight somewhere else.
    private func day(_ text: String) -> Date? {
        let parts = text.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return Calendar(identifier: .gregorian).date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }

    private var title: String {
        switch metric {
        case .views: "Views by post"
        case .engagement: "Engagement rate"
        case .followers: "New followers per day"
        }
    }

    private func explanation(_ points: [Point]) -> String {
        switch metric {
        case .views:
            return "Placed on the day each post went up"
        case .engagement:
            guard !points.isEmpty else { return "Interactions per view" }
            let average = points.map(\.value).reduce(0, +) / Double(points.count)
            return "Interactions per view · average \(average.formatted(.percent.precision(.fractionLength(1))))"
        case .followers:
            return "Last 30 days at most; Instagram keeps no more"
        }
    }

    private var emptyLine: String {
        if metric == .followers {
            return channel == .instagram ? "Instagram sent no follower counts for this period." : "Only Instagram reports new followers per day."
        }
        return "No posts in this period."
    }
}
