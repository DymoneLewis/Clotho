import AppIntents
import Foundation

@available(iOS 17.0, *)
struct CompleteTaskIntent: AppIntent {
    static var title: LocalizedStringResource = "标记日程完成"
    static var description = IntentDescription("从 iPhone 桌面小组件一键完成今日日程，并在 Clotho 中保留默认快捷完成标记。")

    @Parameter(title: "任务 ID")
    var taskID: String

    init() {
        self.taskID = ""
    }

    init(taskID: String) {
        self.taskID = taskID
    }

    func perform() async throws -> some IntentResult {
        _ = await ClothoSharedStore.completeTask(taskID: taskID)
        return .result()
    }
}

@available(iOS 17.0, *)
struct QuickLogLifeStateIntent: AppIntent {
    static var title: LocalizedStringResource = "快速记录生活状态"
    static var description = IntentDescription("从 iPhone 桌面小组件一键记录此刻真实感受，帮助 Clotho 适配排期节奏。")

    @Parameter(title: "状态预设键")
    var presetKey: String

    init() {
        self.presetKey = "calm"
    }

    init(presetKey: String) {
        self.presetKey = presetKey
    }

    func perform() async throws -> some IntentResult {
        switch presetKey {
        case "good":
            _ = await ClothoSharedStore.logQuickLifeState(
                rawText: "此刻状态不错，精力比较稳定。",
                energy: 4,
                recovery: 4,
                moodTags: ["平静"]
            )
        case "tired":
            _ = await ClothoSharedStore.logQuickLifeState(
                rawText: "现在有点累，精力偏低，节奏放轻松一点。",
                energy: 2,
                moodTags: ["疲惫"]
            )
        case "stressed":
            _ = await ClothoSharedStore.logQuickLifeState(
                rawText: "此刻感觉压力有点大，需要留点缓冲。",
                stress: 4,
                moodTags: ["焦虑"]
            )
        case "rest":
            _ = await ClothoSharedStore.logQuickLifeState(
                rawText: "明显有些疲惫，想先休息恢复一下。",
                energy: 2,
                recovery: 2,
                moodTags: ["疲惫"]
            )
        default:
            _ = await ClothoSharedStore.logQuickLifeState(
                rawText: "状态平稳。",
                energy: 3,
                moodTags: ["平静"]
            )
        }
        return .result()
    }
}
