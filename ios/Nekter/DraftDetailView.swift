import SwiftUI

/// One post waiting for approval: what is attached, what it says, and Approve or Reject.
/// Editing the words or slides and attaching pictures stay on the website.
struct DraftDetailView: View {
    @ObservedObject var model: DraftsModel
    let id: String
    let brand: Brand
    let api: API
    let done: (String) async -> Void
    let close: () -> Void
    @State private var busy = false
    @State private var rejecting = false
    @State private var error: String?

    private var draft: Draft? { model.drafts.first { $0.id == id } }

    var body: some View {
        ScrollView {
            if let draft {
                VStack(alignment: .leading, spacing: 16) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(draft.title).font(.title3.bold())
                        Text(draft.kindLine).font(.subheadline).foregroundStyle(.secondary)
                    }
                    DraftMedia(draftID: draft.id, api: api)
                    block("Caption", draft.caption.isEmpty ? "No caption yet." : draft.caption)
                    words(draft)
                    actions(draft)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(16)
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .navigationBarBackButtonHidden(busy)
        .sheet(isPresented: $rejecting) { RejectDraftSheet(id: id, api: api, done: done) }
        // Approved or rejected somewhere else: the screen closes.
        .onChange(of: draft == nil) { if draft == nil && !busy { close() } }
    }

    /// The slides, the Reel script, the text or the picture ideas, whichever the draft has.
    @ViewBuilder private func words(_ draft: Draft) -> some View {
        ForEach(draft.slideJson ?? [], id: \.index) { slide in
            block("Slide \(slide.index)", slide.copy ?? "")
        }
        ForEach(draft.scriptJson?.shots ?? [], id: \.index) { shot in
            let parts = [shot.onScreenText.map { "“\($0)”" }, shot.bRollNotes.map { "Footage: \($0)" }]
            block("Shot \(shot.index)", parts.compactMap { $0 }.joined(separator: "\n"))
        }
        if let text = draft.body, !text.isEmpty { block("Text", text) }
        if draft.format == "image", let ideas = draft.imagePrompts, !ideas.isEmpty {
            block("Picture ideas", ideas.joined(separator: "\n\n"))
        }
    }

    private func block(_ title: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.headline)
            Text(text).font(.subheadline).textSelection(.enabled)
        }
    }

    @ViewBuilder private func actions(_ draft: Draft) -> some View {
        if let error { Text(error).font(.footnote).foregroundStyle(.red) }
        if brand.canApprove {
            Button { Task { await approve() } } label: {
                HStack {
                    if busy { ProgressView().tint(.white) }
                    Text("Approve").font(.headline)
                }
                .frame(maxWidth: .infinity, minHeight: 36)
            }
            .buttonStyle(.borderedProminent)
            .disabled(busy)
        } else {
            Text("A brand admin approves and schedules.").font(.footnote).foregroundStyle(.secondary)
        }
        if brand.canEdit {
            Button(role: .destructive) { rejecting = true } label: {
                Text("Reject").font(.headline).frame(maxWidth: .infinity, minHeight: 36)
            }
            .buttonStyle(.bordered)
            .tint(.red)
            .disabled(busy)
        }
    }

    private func approve() async {
        busy = true
        error = nil
        do {
            try await api.approveDraft(id)
            await done("Approved. Add its pictures or video on the website to finish it.")
        } catch {
            self.error = draftRefusal(error)
            busy = false
        }
    }
}

/// The route answers a draft that was already decided with a code, not words.
private func draftRefusal(_ error: Error) -> String {
    let text = error.localizedDescription
    return text == "illegal_transition" ? "This post was already reviewed." : text
}

/// The website's "Reject draft?" box.
private struct RejectDraftSheet: View {
    let id: String
    let api: API
    let done: (String) async -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var reason = ""
    @State private var busy = false
    @State private var error: String?

    private var trimmed: String { reason.trimmed }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 12) {
                Text("Tell us why so future drafts can learn. A rejected post does not come back.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                TextField("What's wrong with this one?", text: $reason, axis: .vertical)
                    .lineLimit(4...8)
                    .padding(12)
                    .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
                if let error { Text(error).font(.footnote).foregroundStyle(.red) }
                Button(role: .destructive) { Task { await send() } } label: {
                    HStack {
                        if busy { ProgressView().tint(.white) }
                        Text("Reject").font(.headline)
                    }
                    .frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.borderedProminent)
                .tint(.red)
                .disabled(busy || trimmed.isEmpty)
                Spacer(minLength: 0)
            }
            .padding(20)
            .navigationTitle("Reject this post?")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) } }
        }
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled(busy)
    }

    private func send() async {
        busy = true
        error = nil
        do {
            // The server takes at most 500 characters.
            try await api.rejectDraft(id, reason: String(trimmed.prefix(500)))
            dismiss()
            await done("Post rejected")
        } catch {
            self.error = draftRefusal(error)
            busy = false
        }
    }
}
