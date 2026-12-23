import Foundation

/// Shared value-type Codable models exchanged between ClothoIOS main app and ClothoWidgetExtension.
struct WidgetProgress: Codable, Equatable, Sendable {
    let total: Int
    let done: Int
    let remaining: Int
    let p0_total: Int
    let p0_done: Int
    let actual_minutes_today: Int

    var completionFraction: Double {
        guard total > 0 else { return 0 }
        return min(1.0, max(0.0, Double(done) / Double(total)))
    }

    var actualDurationShort: String {
        let mins = max(0, actual_minutes_today)
        if mins == 0 { return "0m" }
        let h = mins / 60
        let m = mins % 60
        if h > 0 && m > 0 { return "\(h)h\(m)m" }
        if h > 0 { return "\(h)h" }
        return "\(m)m"
    }
}

struct WidgetTaskItem: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let priority: String
    let status: String
    let start_time: String
    let end_time: String
    let duration_minutes: Int
    let actual_duration_minutes: Int

    var timeLabel: String {
        if !start_time.isEmpty && !end_time.isEmpty {
            return "\(start_time)–\(end_time)"
        }
        if !start_time.isEmpty {
            return start_time
        }
        return "\(duration_minutes)m"
    }

    var isInProgress: Bool {
        status == "in_progress"
    }
}

struct WidgetLifeState: Codable, Equatable, Sendable {
    let has_today_state: Bool
    let latest_time: String
    let summary: String
    let strategy_mode: String
    let strategy_label: String
}

struct WidgetFocusSession: Codable, Equatable, Sendable {
    let id: String
    let task_id: String
    let task_title: String
    let mode: String
    let planned_minutes: Int
    let started_at: String
}

struct WidgetSummaryResponse: Codable, Equatable, Sendable {
    let ok: Bool
    let date: String
    let timezone: String
    let generated_at: String
    let progress: WidgetProgress
    let now_task: WidgetTaskItem?
    let upcoming_tasks: [WidgetTaskItem]
    let recent_done_tasks: [WidgetTaskItem]
    let life_state: WidgetLifeState
    let active_focus: WidgetFocusSession?

    static var placeholder: WidgetSummaryResponse {
        let sampleNow = WidgetTaskItem(
            id: "sample_1",
            title: "推进核心方案与重点产出",
            priority: "P0",
            status: "in_progress",
            start_time: "14:00",
            end_time: "15:30",
            duration_minutes: 90,
            actual_duration_minutes: 35
        )
        let sampleNext = WidgetTaskItem(
            id: "sample_2",
            title: "30 分钟速写临摹练习",
            priority: "P1",
            status: "todo",
            start_time: "16:00",
            end_time: "16:30",
            duration_minutes: 30,
            actual_duration_minutes: 0
        )
        let sampleThird = WidgetTaskItem(
            id: "sample_3",
            title: "日终状态回顾与轻度拉伸",
            priority: "P2",
            status: "todo",
            start_time: "20:00",
            end_time: "20:30",
            duration_minutes: 30,
            actual_duration_minutes: 0
        )
        return WidgetSummaryResponse(
            ok: true,
            date: Self.todayISO,
            timezone: "Asia/Shanghai",
            generated_at: "",
            progress: WidgetProgress(
                total: 5,
                done: 2,
                remaining: 3,
                p0_total: 2,
                p0_done: 1,
                actual_minutes_today: 85
            ),
            now_task: sampleNow,
            upcoming_tasks: [sampleNow, sampleNext, sampleThird],
            recent_done_tasks: [],
            life_state: WidgetLifeState(
                has_today_state: true,
                latest_time: "10:15",
                summary: "精力较好(4/5) · 意愿:画画",
                strategy_mode: "normal",
                strategy_label: "正常模式"
            ),
            active_focus: nil
        )
    }

    static var emptyUnauthenticated: WidgetSummaryResponse {
        WidgetSummaryResponse(
            ok: false,
            date: Self.todayISO,
            timezone: "Asia/Shanghai",
            generated_at: "",
            progress: WidgetProgress(total: 0, done: 0, remaining: 0, p0_total: 0, p0_done: 0, actual_minutes_today: 0),
            now_task: nil,
            upcoming_tasks: [],
            recent_done_tasks: [],
            life_state: WidgetLifeState(has_today_state: false, latest_time: "", summary: "", strategy_mode: "normal", strategy_label: "正常模式"),
            active_focus: nil
        )
    }

    private static var todayISO: String {
        let fmt = DateFormatter()
        fmt.dateFormat = "yyyy-MM-dd"
        fmt.locale = Locale(identifier: "en_US_POSIX")
        return fmt.string(from: Date())
    }
}

struct WidgetCompleteTaskResponse: Codable, Sendable {
    let ok: Bool
    let task_id: String
    let summary: WidgetSummaryResponse
}
