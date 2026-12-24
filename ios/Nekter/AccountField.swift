import SwiftUI

/// Instagram accounts as chips: the field behind "Collab with" and "Tag people" (components/reels/account-picker.tsx).
struct AccountField: View {
    let label: String
    @Binding var names: [String]
    let max: Int
    /// Said when one more would pass `max`.
    let tooMany: String
    var help: String?
    let suggestions: [CollabSuggestion]
    /// Whether the latest saved accounts show before anything is typed.
    let recents: Bool
    let ref: String
    let api: API

    @State private var text = ""
    @State private var accounts: [CollabAccount] = []
    @State private var problem: String?
    @FocusState private var typing: Bool

    private var full: Bool { names.count >= max }
    private var typed: String { Self.clean(text) }
    private var term: String {
        String(text.trimmingCharacters(in: .whitespacesAndNewlines).drop { $0 == "@" })
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(label).font(.headline)
            if !names.isEmpty { chips }
            if !full {
                TextField(names.isEmpty ? "Type @username" : "Add another", text: $text)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.twitter)
                    .submitLabel(.done)
                    .focused($typing)
                    .onSubmit { add(Self.split(text)) }
                    .onChange(of: text) {
                        if text.contains(where: Self.separates) { add(Self.split(text)) } else if !text.isEmpty { problem = nil }
                    }
                    .padding(12)
                    .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
                if typing { matches }
            }
            if let problem { Text(problem).font(.footnote).foregroundStyle(.red) }
            if !full { suggested }
            if full || help != nil {
                Text([full ? "\(max) of \(max) added. Remove one to add another." : nil, help].compactMap { $0 }.joined(separator: " "))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        .task(id: "\(typing)-\(term)") { await search() }
    }

    private var chips: some View {
        FlowRow {
            ForEach(names, id: \.self) { name in
                HStack(spacing: 2) {
                    Text("@\(name)").font(.subheadline)
                    Button {
                        problem = nil
                        names.removeAll { $0 == name }
                    } label: { Image(systemName: "xmark").font(.caption).frame(width: 32, height: 32) }
                        .tint(.secondary)
                        .accessibilityLabel("Remove @\(name)")
                }
                .padding(.leading, 12)
                .background(.quaternary, in: Capsule())
            }
        }
    }

    @ViewBuilder private var matches: some View {
        let shown = accounts.filter { !names.contains($0.handle) }
        ForEach(shown) { account in row("@\(account.handle)", account.detail) { add([account.handle]) } }
        if Self.isUsername(typed) && !names.contains(typed) && !shown.contains(where: { $0.handle == typed }) {
            row("Add @\(typed)", "") { add([typed]) }
        }
    }

    @ViewBuilder private var suggested: some View {
        let loose = suggestions.filter { !names.contains($0.handle) }
        if !loose.isEmpty {
            Text("Suggested").font(.footnote).foregroundStyle(.secondary)
            FlowRow {
                ForEach(loose) { suggestion in
                    Button { add([suggestion.handle]) } label: {
                        VStack(alignment: .leading, spacing: 0) {
                            Text("@\(suggestion.handle)").font(.subheadline.weight(.medium)).foregroundStyle(.primary)
                            Text(suggestion.reason).font(.caption).foregroundStyle(.secondary)
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                        .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private func row(_ title: String, _ detail: String, pick: @escaping () -> Void) -> some View {
        Button(action: pick) {
            VStack(alignment: .leading, spacing: 0) {
                Text(title).font(.subheadline.weight(.medium))
                if !detail.isEmpty { Text(detail).font(.caption).foregroundStyle(.secondary) }
            }
            .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
            .padding(.horizontal, 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    /// Adds all of them, or none and says why.
    private func add(_ raw: [String]) {
        var next = names
        for item in raw {
            let name = Self.clean(item)
            if name.isEmpty || next.contains(name) { continue }
            guard Self.isUsername(name) else {
                problem = "\"\(item.trimmingCharacters(in: .whitespacesAndNewlines))\" is not an Instagram username. Use letters, numbers, periods and underscores, up to 30, with no period at the start or end."
                return
            }
            guard next.count < max else {
                problem = tooMany
                return
            }
            next.append(name)
        }
        problem = nil
        text = ""
        if next != names { names = next }
    }

    /// The search waits a moment after the last key.
    private func search() async {
        guard typing, !full, recents || !term.isEmpty else {
            accounts = []
            return
        }
        try? await Task.sleep(for: .milliseconds(200))
        if Task.isCancelled { return }
        let found = await api.collabAccounts(ref: ref, q: term)
        if !Task.isCancelled { accounts = found }
    }

    // The website's rules (lib/publishing/collaborators.ts).

    private static func separates(_ c: Character) -> Bool { c.isWhitespace || c == "," || c == ";" }

    private static func split(_ text: String) -> [String] { text.split(whereSeparator: separates).map(String.init) }

    private static func clean(_ raw: String) -> String {
        String(raw.trimmingCharacters(in: .whitespacesAndNewlines).drop { $0 == "@" }).lowercased()
    }

    private static func isUsername(_ name: String) -> Bool {
        (1...30).contains(name.count)
            && name.allSatisfy { ($0.isASCII && ($0.isLowercase || $0.isNumber)) || $0 == "." || $0 == "_" }
            && !name.hasPrefix(".") && !name.hasSuffix(".")
    }
}

/// Items left to right, onto a new line when the row is full.
struct FlowRow: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let frames = frames(subviews, width: proposal.width ?? .infinity)
        return CGSize(width: proposal.width ?? frames.map(\.maxX).max() ?? 0, height: frames.map(\.maxY).max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, frame) in zip(subviews, frames(subviews, width: bounds.width)) {
            view.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY), proposal: ProposedViewSize(frame.size))
        }
    }

    private func frames(_ subviews: Subviews, width: CGFloat) -> [CGRect] {
        var x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0
        return subviews.map { view in
            let size = view.sizeThatFits(ProposedViewSize(width: width, height: nil))
            if x > 0 && x + size.width > width {
                x = 0
                y += line + spacing
                line = 0
            }
            let frame = CGRect(origin: CGPoint(x: x, y: y), size: size)
            x += size.width + spacing
            line = Swift.max(line, size.height)
            return frame
        }
    }
}
