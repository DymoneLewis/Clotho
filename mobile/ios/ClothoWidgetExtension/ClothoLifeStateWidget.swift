import SwiftUI
import WidgetKit

/// Dedicated Quick Life State Widget (Small & Medium) — zero KPI score, calm one-tap state logging on iOS 17+.
struct ClothoLifeStateWidget: Widget {
    let kind: String = "ClothoLifeStateWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: ClothoTimelineProvider()) { entry in
            ClothoLifeStateWidgetView(entry: entry)
        }
        .configurationDisplayName("Clotho 生活状态快记")
        .description("查看当前生活状态与推荐节奏；在 iOS 17+ 上支持桌面一键轻记此刻感受。")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

struct ClothoLifeStateWidgetView: View {
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var colorScheme
    let entry: ClothoWidgetEntry

    var body: some View {
        Group {
            if family == .systemMedium {
                mediumView
            } else {
                smallView
            }
        }
        .clothoWidgetBackground(ClothoWidgetPalette.background(for: colorScheme))
        .widgetURL(URL(string: "clotho://life-state/quick"))
    }

    private var smallView: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Image(systemName: "waveform.path.ecg")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(ClothoWidgetPalette.strategyColor(entry.summary.life_state.strategy_mode))
                Text("生活状态")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                Spacer()
            }

            if !entry.isLoggedIn {
                Spacer()
                Text("打开 Clotho 登录")
                    .font(.subheadline.weight(.semibold))
                Spacer()
            } else if entry.summary.life_state.has_today_state {
                Text(entry.summary.life_state.strategy_label)
                    .font(.headline.weight(.semibold))
                Text(entry.summary.life_state.summary)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(3)
                Spacer(minLength: 2)
                Text("更新于 \(entry.summary.life_state.latest_time)")
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
            } else {
                Spacer()
                Text("今日尚未记录")
                    .font(.subheadline.weight(.semibold))
                Text("轻点说一句此刻感受（完全可选）")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                Spacer()
            }
        }
    }

    private var mediumView: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center) {
                HStack(spacing: 5) {
                    Image(systemName: "waveform.path.ecg")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(ClothoWidgetPalette.strategyColor(entry.summary.life_state.strategy_mode))
                    Text("此刻生活状态")
                        .font(.subheadline.weight(.semibold))
                }
                Spacer()
                let col = ClothoWidgetPalette.strategyColor(entry.summary.life_state.strategy_mode)
                Text(entry.summary.life_state.strategy_label)
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundStyle(col)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(col.opacity(0.14), in: Capsule())
            }

            if entry.summary.life_state.has_today_state {
                Text("\(entry.summary.life_state.latest_time) · \(entry.summary.life_state.summary)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            } else {
                Text("今日未记录（未知），点下方轻记或打开自由输入")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }

            Spacer(minLength: 0)

            HStack(spacing: 7) {
                stateChip(label: "状态不错", icon: "sun.max", presetKey: "good", tint: .green)
                stateChip(label: "有点累", icon: "cloud", presetKey: "tired", tint: .blue)
                stateChip(label: "压力偏大", icon: "wind", presetKey: "stressed", tint: .orange)
                stateChip(label: "想休息", icon: "moon.zzz", presetKey: "rest", tint: .purple)
            }
        }
    }

    @ViewBuilder
    private func stateChip(label: String, icon: String, presetKey: String, tint: Color) -> some View {
        if #available(iOS 17.0, *) {
            Button(intent: QuickLogLifeStateIntent(presetKey: presetKey)) {
                chipBody(label: label, icon: icon, tint: tint)
            }
            .buttonStyle(.plain)
        } else {
            Link(destination: URL(string: "clotho://life-state/quick")!) {
                chipBody(label: label, icon: icon, tint: tint)
            }
        }
    }

    private func chipBody(label: String, icon: String, tint: Color) -> some View {
        VStack(spacing: 4) {
            Image(systemName: icon)
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(tint)
            Text(label)
                .font(.system(size: 10.5, weight: .semibold))
                .foregroundStyle(.primary)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 8)
        .background(ClothoWidgetPalette.surface(for: colorScheme), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }
}
