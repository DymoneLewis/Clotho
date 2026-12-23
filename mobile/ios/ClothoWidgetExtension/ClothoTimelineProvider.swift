import Foundation
import WidgetKit

struct ClothoWidgetEntry: TimelineEntry {
    let date: Date
    let summary: WidgetSummaryResponse
    let isLoggedIn: Bool
    let isStaleCache: Bool
}

struct ClothoTimelineProvider: TimelineProvider {
    func placeholder(in context: Context) -> ClothoWidgetEntry {
        ClothoWidgetEntry(
            date: Date(),
            summary: .placeholder,
            isLoggedIn: true,
            isStaleCache: false
        )
    }

    func getSnapshot(in context: Context, completion: @escaping (ClothoWidgetEntry) -> Void) {
        if context.isPreview {
            completion(placeholder(in: context))
            return
        }
        let loggedIn = ClothoSharedStore.isLoggedIn
        let cached = ClothoSharedStore.loadCachedSnapshot() ?? (loggedIn ? .placeholder : .emptyUnauthenticated)
        completion(ClothoWidgetEntry(date: Date(), summary: cached, isLoggedIn: loggedIn, isStaleCache: false))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<ClothoWidgetEntry>) -> Void) {
        let loggedIn = ClothoSharedStore.isLoggedIn
        guard loggedIn else {
            let entry = ClothoWidgetEntry(
                date: Date(),
                summary: .emptyUnauthenticated,
                isLoggedIn: false,
                isStaleCache: false
            )
            let nextRefresh = Calendar.current.date(byAdding: .minute, value: 30, to: Date()) ?? Date().addingTimeInterval(1800)
            completion(Timeline(entries: [entry], policy: .after(nextRefresh)))
            return
        }

        Task {
            let now = Date()
            if let live = await ClothoSharedStore.fetchWidgetSummary() {
                let entry = ClothoWidgetEntry(date: now, summary: live, isLoggedIn: true, isStaleCache: false)
                let nextDate = Self.computeNextRefreshDate(from: now, summary: live)
                completion(Timeline(entries: [entry], policy: .after(nextDate)))
            } else if let cached = ClothoSharedStore.loadCachedSnapshot() {
                let entry = ClothoWidgetEntry(date: now, summary: cached, isLoggedIn: true, isStaleCache: true)
                let nextDate = Calendar.current.date(byAdding: .minute, value: 15, to: now) ?? now.addingTimeInterval(900)
                completion(Timeline(entries: [entry], policy: .after(nextDate)))
            } else {
                let entry = ClothoWidgetEntry(date: now, summary: .emptyUnauthenticated, isLoggedIn: true, isStaleCache: true)
                let nextDate = Calendar.current.date(byAdding: .minute, value: 15, to: now) ?? now.addingTimeInterval(900)
                completion(Timeline(entries: [entry], policy: .after(nextDate)))
            }
        }
    }

    /// Pick the nearest upcoming task boundary (within 5..30 min) or default to 20 minutes.
    private static func computeNextRefreshDate(from now: Date, summary: WidgetSummaryResponse) -> Date {
        let defaultNext = Calendar.current.date(byAdding: .minute, value: 20, to: now) ?? now.addingTimeInterval(1200)
        let cal = Calendar.current
        var earliestBoundary: Date? = nil

        for task in summary.upcoming_tasks.prefix(4) {
            for hhmm in [task.start_time, task.end_time] {
                let parts = hhmm.split(separator: ":")
                guard parts.count == 2,
                      let h = Int(parts[0]),
                      let m = Int(parts[1]),
                      let candidate = cal.date(bySettingHour: h, minute: m, second: 0, of: now),
                      candidate > now.addingTimeInterval(180) else {
                    continue
                }
                if let cur = earliestBoundary {
                    if candidate < cur { earliestBoundary = candidate }
                } else {
                    earliestBoundary = candidate
                }
            }
        }

        if let bound = earliestBoundary, bound < defaultNext {
            return bound
        }
        return defaultNext
    }
}
