import SwiftUI

/// "Change time" on a scheduled post with no cut behind it: a new date and time, saved to the calendar.
/// A cut's time changes on its own screen.
struct ChangeTimeButton: View {
    let post: CalendarPost
    let api: API
    let moved: (Date) async -> Void
    @State private var open = false

    var body: some View {
        Button { open = true } label: {
            Text("Change time").frame(maxWidth: .infinity, minHeight: 32)
        }
        .buttonStyle(.bordered)
        .sheet(isPresented: $open) { ChangeTimeSheet(post: post, api: api, moved: moved) }
    }
}

private struct ChangeTimeSheet: View {
    let post: CalendarPost
    let api: API
    let moved: (Date) async -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var when: Date
    @State private var busy = false
    @State private var error: String?

    init(post: CalendarPost, api: API, moved: @escaping (Date) async -> Void) {
        self.post = post
        self.api = api
        self.moved = moved
        _when = State(initialValue: max(post.date, Date().addingTimeInterval(3600)))
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    DatePicker("Date and time", selection: $when, in: Date()...)
                        .datePickerStyle(.graphical)
                    Button { Task { await save() } } label: {
                        HStack {
                            if busy { ProgressView().tint(.white) }
                            Text("Save").font(.headline)
                        }
                        .frame(maxWidth: .infinity, minHeight: 44)
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(busy || when == post.date)
                    if let error { Text(error).font(.footnote).foregroundStyle(.red) }
                }
                .padding(20)
            }
            .navigationTitle("Change time")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) } }
        }
        .tint(.orange)
        .presentationDetents([.large])
        .interactiveDismissDisabled(busy)
    }

    private func save() async {
        busy = true
        error = nil
        // To the minute, as the website's time field.
        let date = Date(timeIntervalSince1970: (when.timeIntervalSince1970 / 60).rounded(.down) * 60)
        do {
            try await api.movePost(post.id, to: date)
            dismiss()
            await moved(date)
        } catch {
            self.error = error.localizedDescription
            busy = false
        }
    }
}
