import SwiftUI

/// The picked brand's posts that wait for approval, fetched with the cuts.
@MainActor
final class DraftsModel: ObservableObject {
    @Published private(set) var drafts: [Draft] = []
    @Published private(set) var error: String?

    private var brandID = ""

    func load(_ api: API, brandID: String) async {
        if brandID != self.brandID {
            self.brandID = brandID
            drafts = []
            error = nil
        }
        do {
            let found = try await api.drafts(brandID: brandID)
            guard brandID == self.brandID else { return }
            drafts = found.filter(\.waiting)
            error = nil
        } catch {
            if Task.isCancelled || (error as? URLError)?.code == .cancelled { return }
            guard brandID == self.brandID else { return }
            self.error = "Couldn't load the posts to approve."
        }
    }
}

/// "Posts to approve", under the cuts in Review.
struct DraftsSection: View {
    @ObservedObject var model: DraftsModel

    var body: some View {
        if let error = model.error { Text(error).font(.footnote).foregroundStyle(.red) }
        if !model.drafts.isEmpty {
            Text("Posts to approve").font(.headline)
            ForEach(model.drafts) { draft in
                NavigationLink(value: ReviewRoute.draft(draft.id)) { row(draft) }
                    .buttonStyle(.plain)
            }
        }
    }

    private func row(_ draft: Draft) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(draft.title).font(.subheadline.weight(.semibold)).lineLimit(1)
                if !draft.caption.isEmpty { Text(draft.caption).font(.footnote).foregroundStyle(.secondary).lineLimit(2) }
                Text(draft.kindLine).font(.caption).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(.footnote).foregroundStyle(.tertiary).accessibilityHidden(true)
        }
        .padding(12)
        .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
        .contentShape(Rectangle())
    }
}
