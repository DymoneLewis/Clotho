import SwiftUI
import WidgetKit

// MARK: - Shared Visual Tokens for Clotho Widgets

enum ClothoWidgetPalette {
    static func background(for colorScheme: ColorScheme) -> Color {
        let isSnow = ClothoSharedStore.bgEffect == "snow"
        if colorScheme == .dark {
            return isSnow
                ? Color(red: 21/255.0, green: 26/255.0, blue: 36/255.0)
                : Color(red: 25/255.0, green: 25/255.0, blue: 25/255.0)
        }
        return isSnow
            ? Color(red: 246/255.0, green: 250/255.0, blue: 255/255.0)
            : Color.white
    }

    static func surface(for colorScheme: ColorScheme) -> Color {
        colorScheme == .dark ? Color.white.opacity(0.07) : Color.black.opacity(0.04)
    }

    static func priorityColor(_ priority: String) -> Color {
        switch priority.uppercased() {
        case "P0": return Color(red: 215/255.0, green: 52/255.0, blue: 62/255.0)
        case "P1": return Color(red: 0/255.0, green: 112/255.0, blue: 224/255.0)
        default: return Color.secondary
        }
    }

    static func strategyColor(_ mode: String) -> Color {
        switch mode {
        case "recovery": return Color.orange
        case "light": return Color.blue
        case "explore": return Color.purple
        default: return Color.green
        }
    }
}

extension View {
    @ViewBuilder
    func clothoWidgetBackground(_ color: Color) -> some View {
        if #available(iOS 17.0, *) {
            self.containerBackground(for: .widget) {
                color
            }
        } else {
            self.padding()
                .background(color)
        }
    }
}

// MARK: - Today Schedule Widget (Small / Medium / Large / Lock Screen)

struct ClothoTodayWidget: Widget {
    let kind: String = "ClothoTodayWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: ClothoTimelineProvider()) { entry in
            ClothoTodayWidgetView(entry: entry)
        }
        .configurationDisplayName("Clotho 今日日程")
        .description("抬眼查看今日进度、下一项日程与生活状态，支持 iOS 17+ 桌面一键勾选完成。")
        .supportedFamilies([
            .systemSmall,
            .systemMedium,
            .systemLarge,
            .accessoryRectangular,
            .accessoryCircular,
        ])
    }
}

struct ClothoTodayWidgetView: View {
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var colorScheme
    let entry: ClothoWidgetEntry

    var body: some View {
        switch family {
        case .systemSmall:
            smallView
                .clothoWidgetBackground(ClothoWidgetPalette.background(for: colorScheme))
                .widgetURL(URL(string: "clotho://today"))
        case .systemMedium:
            mediumView
                .clothoWidgetBackground(ClothoWidgetPalette.background(for: colorScheme))
                .widgetURL(URL(string: "clotho://today"))
        case .systemLarge:
            largeView
                .clothoWidgetBackground(ClothoWidgetPalette.background(for: colorScheme))
                .widgetURL(URL(string: "clotho://today"))
        case .accessoryRectangular:
            lockRectangularView
                .clothoWidgetBackground(Color.clear)
                .widgetURL(URL(string: "clotho://today"))
        case .accessoryCircular:
            lockCircularView
                .clothoWidgetBackground(Color.clear)
                .widgetURL(URL(string: "clotho://today"))
        default:
            smallView
                .clothoWidgetBackground(ClothoWidgetPalette.background(for: colorScheme))
        }
    }

    // MARK: Small (Now Focus)

    private var smallView: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .center) {
                Text(shortDateText)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                Spacer()
                Text("\(entry.summary.progress.done)/\(entry.summary.progress.total)")
                    .font(.caption2.weight(.bold).monospacedDigit())
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(ClothoWidgetPalette.surface(for: colorScheme), in: Capsule())
            }

            if !entry.isLoggedIn {
                Spacer()
                Text("打开 Clotho 登录")
                    .font(.subheadline.weight(.semibold))
                Text("同步你的今日排期与生活状态")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                Spacer()
            } else if let nowTask = entry.summary.now_task {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 4) {
                        Circle()
                            .fill(ClothoWidgetPalette.priorityColor(nowTask.priority))
                            .frame(width: 6, height: 6)
                        Text(nowTask.timeLabel)
                            .font(.caption2.weight(.medium).monospacedDigit())
                            .foregroundStyle(.secondary)
                    }
                    Text(nowTask.title)
                        .font(.subheadline.weight(.semibold))
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 4)
                HStack(alignment: .center, spacing: 6) {
                    strategyPill
                    Spacer()
                    completeTaskControl(taskID: nowTask.id, compact: true)
                }
            } else {
                Spacer()
                Text(entry.summary.progress.total > 0 ? "今日已全部收尾" : "今日尚未排期")
                    .font(.subheadline.weight(.semibold))
                Text(entry.summary.progress.actual_minutes_today > 0 ? "实投 \(entry.summary.progress.actualDurationShort)" : "点击进入 Clotho 规划")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                Spacer()
            }
        }
    }

    // MARK: Medium (Today Strip)

    private var mediumView: some View {
        HStack(spacing: 12) {
            // Left column: progress ring + actual minutes + strategy
            VStack(alignment: .leading, spacing: 6) {
                Text(shortDateText)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)

                ZStack {
                    Circle()
                        .stroke(Color.primary.opacity(0.12), lineWidth: 5)
                    Circle()
                        .trim(from: 0, to: entry.summary.progress.completionFraction)
                        .stroke(Color.primary, style: StrokeStyle(lineWidth: 5, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                    VStack(spacing: 0) {
                        Text("\(entry.summary.progress.done)/\(entry.summary.progress.total)")
                            .font(.caption.weight(.bold).monospacedDigit())
                    }
                }
                .frame(width: 50, height: 50)
                .padding(.vertical, 2)

                if entry.summary.progress.actual_minutes_today > 0 {
                    Text("实投 \(entry.summary.progress.actualDurationShort)")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
                strategyPill
            }
            .frame(width: 88, alignment: .leading)

            Divider()

            // Right column: up to 3 upcoming tasks with one-tap completion
            VStack(alignment: .leading, spacing: 6) {
                if !entry.isLoggedIn {
                    Spacer()
                    Text("请先在 Clotho 登录账号")
                        .font(.subheadline.weight(.medium))
                    Text("登录后将自动同步今日排期")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Spacer()
                } else if entry.summary.upcoming_tasks.isEmpty {
                    Spacer()
                    Text(entry.summary.progress.total > 0 ? "今天的事情都完成啦" : "今日暂无待推进日程")
                        .font(.subheadline.weight(.semibold))
                    Text("轻点卡片前往日程安排或 AI 重排")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                    Spacer()
                } else {
                    ForEach(entry.summary.upcoming_tasks.prefix(3)) { task in
                        taskRow(task)
                    }
                    Spacer(minLength: 0)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    // MARK: Large (Today & State Workbench)

    private var largeView: some View {
        VStack(alignment: .leading, spacing: 10) {
            // Header
            HStack(alignment: .center) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("今日日程 · \(shortDateText)")
                        .font(.headline.weight(.semibold))
                    HStack(spacing: 6) {
                        Text("完成 \(entry.summary.progress.done)/\(entry.summary.progress.total)")
                        if entry.summary.progress.actual_minutes_today > 0 {
                            Text("· 实投 \(entry.summary.progress.actualDurationShort)")
                        }
                    }
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
                }
                Spacer()
                strategyPill
            }

            // Life state strip (if logged)
            if entry.summary.life_state.has_today_state {
                HStack(spacing: 6) {
                    Image(systemName: "waveform.path.ecg")
                        .font(.caption2)
                        .foregroundStyle(ClothoWidgetPalette.strategyColor(entry.summary.life_state.strategy_mode))
                    Text("\(entry.summary.life_state.latest_time) \(entry.summary.life_state.summary)")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(ClothoWidgetPalette.surface(for: colorScheme), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            }

            // Upcoming tasks list (up to 5)
            VStack(alignment: .leading, spacing: 7) {
                if !entry.isLoggedIn {
                    Text("请打开 Clotho 登录账号以同步日程。")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .padding(.vertical, 18)
                } else if entry.summary.upcoming_tasks.isEmpty {
                    Text(entry.summary.progress.total > 0 ? "今日排期已全部收尾，好好休息吧。" : "今日暂无待推进日程，点下方快速规划。")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .padding(.vertical, 18)
                } else {
                    ForEach(entry.summary.upcoming_tasks.prefix(5)) { task in
                        taskRow(task)
                    }
                }
            }

            Spacer(minLength: 4)

            // Bottom quick deep-link bar
            HStack(spacing: 8) {
                quickLinkButton(title: "记录状态", icon: "heart.text.square", urlString: "clotho://life-state/quick")
                quickLinkButton(title: "AI 重排", icon: "sparkles", urlString: "clotho://reschedule")
                quickLinkButton(title: "专注时钟", icon: "timer", urlString: "clotho://focus")
            }
        }
    }

    // MARK: Lock Screen Views

    private var lockRectangularView: some View {
        VStack(alignment: .leading, spacing: 2) {
            if let t = entry.summary.now_task {
                HStack(spacing: 4) {
                    Text(t.timeLabel)
                        .font(.caption2.weight(.semibold).monospacedDigit())
                    Spacer()
                    Text("\(entry.summary.progress.done)/\(entry.summary.progress.total)")
                        .font(.caption2.monospacedDigit())
                }
                .foregroundStyle(.secondary)
                Text(t.title)
                    .font(.caption.weight(.semibold))
                    .lineLimit(2)
            } else {
                Text("Clotho")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.secondary)
                Text(entry.summary.progress.total > 0 ? "今日任务已全部完成" : "今日暂无待办日程")
                    .font(.caption.weight(.medium))
            }
        }
    }

    private var lockCircularView: some View {
        Gauge(value: entry.summary.progress.completionFraction) {
            Text("Clotho")
        } currentValueLabel: {
            Text("\(entry.summary.progress.done)")
                .font(.caption.weight(.bold).monospacedDigit())
        }
        .gaugeStyle(.accessoryCircular)
    }

    // MARK: Shared Subviews

    private var shortDateText: String {
        let parts = entry.summary.date.split(separator: "-")
        if parts.count == 3 {
            return "\(Int(parts[1]) ?? 1)月\(Int(parts[2]) ?? 1)日"
        }
        return "今日"
    }

    private var strategyPill: some View {
        let mode = entry.summary.life_state.strategy_mode
        let label = entry.summary.life_state.strategy_label
        let col = ClothoWidgetPalette.strategyColor(mode)
        return Text(label)
            .font(.system(size: 10, weight: .semibold))
            .foregroundStyle(col)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(col.opacity(0.14), in: Capsule())
    }

    private func taskRow(_ task: WidgetTaskItem) -> some View {
        HStack(spacing: 7) {
            completeTaskControl(taskID: task.id, compact: false)
            Link(destination: URL(string: "clotho://task/\(task.id)") ?? URL(string: "clotho://today")!) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(task.title)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    HStack(spacing: 4) {
                        Circle()
                            .fill(ClothoWidgetPalette.priorityColor(task.priority))
                            .frame(width: 5, height: 5)
                        Text(task.timeLabel)
                            .font(.system(size: 10.5).monospacedDigit())
                            .foregroundStyle(.secondary)
                        if task.actual_duration_minutes > 0 {
                            Text("· 实 \(task.actual_duration_minutes)m")
                                .font(.system(size: 10).monospacedDigit())
                                .foregroundStyle(.secondary)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    @ViewBuilder
    private func completeTaskControl(taskID: String, compact: Bool) -> some View {
        if #available(iOS 17.0, *) {
            Button(intent: CompleteTaskIntent(taskID: taskID)) {
                Image(systemName: compact ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: compact ? 20 : 15, weight: .medium))
                    .foregroundStyle(compact ? Color.primary : Color.secondary)
            }
            .buttonStyle(.plain)
        } else {
            Image(systemName: "circle")
                .font(.system(size: 14))
                .foregroundStyle(.secondary)
        }
    }

    private func quickLinkButton(title: String, icon: String, urlString: String) -> some View {
        Link(destination: URL(string: urlString) ?? URL(string: "clotho://today")!) {
            HStack(spacing: 4) {
                Image(systemName: icon)
                    .font(.system(size: 11, weight: .medium))
                Text(title)
                    .font(.system(size: 11, weight: .semibold))
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
            .background(ClothoWidgetPalette.surface(for: colorScheme), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            .foregroundStyle(.primary)
        }
    }
}
