import Foundation
import UserNotifications

struct MobileReminderItem: Codable {
    let id: String
    let title: String
    let description: String
    let priority: String
    let plan_level: String
    let scheduled_date: String
    let start_time: String
    let end_time: String
    let remind_before_minutes: Int?
    let remind_at: String
}

struct MobileRemindersResponse: Codable {
    let timezone: String
    let server_time: String
    let reminders: [MobileReminderItem]
}

@MainActor
final class NotificationManager: NSObject, ObservableObject {
    @Published var authorizationStatus: UNAuthorizationStatus = .notDetermined
    @Published var scheduledCount: Int = 0
    @Published var lastSyncText: String = "尚未同步"

    override init() {
        super.init()
        UNUserNotificationCenter.current().delegate = self
    }

    func refreshAuthorizationStatus() {
        UNUserNotificationCenter.current().getNotificationSettings { [weak self] settings in
            Task { @MainActor in
                self?.authorizationStatus = settings.authorizationStatus
            }
        }
    }

    func requestPermissionIfNeeded() async -> Bool {
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        if settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional {
            authorizationStatus = settings.authorizationStatus
            return true
        }
        do {
            let granted = try await center.requestAuthorization(options: [.alert, .sound, .badge])
            refreshAuthorizationStatus()
            return granted
        } catch {
            return false
        }
    }

    func presentImmediateNotification(title: String, body: String) {
        Task {
            let granted = await requestPermissionIfNeeded()
            guard granted else { return }
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = body
            content.sound = .default
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: 0.5, repeats: false)
            let req = UNNotificationRequest(
                identifier: "clotho_inapp_\(UUID().uuidString)",
                content: content,
                trigger: trigger
            )
            try? await UNUserNotificationCenter.current().add(req)
        }
    }

    func syncFromBackend(store: ServerStore) {
        let baseURL = store.activeURLString
        let token = store.authToken
        guard !baseURL.isEmpty, !token.isEmpty,
              let url = URL(string: "\(baseURL)/api/mobile/upcoming-reminders?days=7") else {
            return
        }

        Task {
            let granted = await requestPermissionIfNeeded()
            guard granted else {
                lastSyncText = "未开启系统通知权限"
                return
            }

            var req = URLRequest(url: url)
            req.timeoutInterval = 8.0
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")

            do {
                let (data, resp) = try await URLSession.shared.data(for: req)
                guard let http = resp as? HTTPURLResponse, http.statusCode == 200 else { return }
                let decoded = try JSONDecoder().decode(MobileRemindersResponse.self, from: data)
                try await scheduleLocalNotifications(items: decoded.reminders, tzName: decoded.timezone)
            } catch {
                // Non-fatal: server might be temporarily unreachable on cellular network
            }
        }
    }

    private func scheduleLocalNotifications(items: [MobileReminderItem], tzName: String) async throws {
        let center = UNUserNotificationCenter.current()
        let existing = await center.pendingNotificationRequests()
        let oldClothoIds = existing.map(\.identifier).filter { $0.hasPrefix("clotho_tsk_") }
        center.removePendingNotificationRequests(withIdentifiers: oldClothoIds)

        let formatter = DateFormatter()
        formatter.dateFormat = "yyyy-MM-dd HH:mm"
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: tzName) ?? .current

        let now = Date()
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = formatter.timeZone

        var count = 0
        for item in items.prefix(50) {
            guard let fireDate = formatter.date(from: item.remind_at), fireDate > now else {
                continue
            }

            let content = UNMutableNotificationContent()
            content.title = "Clotho 提醒：[\(item.priority)] \(item.title)"
            let timeInfo: String
            if item.plan_level == "year" || item.plan_level == "month" {
                let tag = item.plan_level == "year" ? "年度 DDL" : "月度 DDL"
                timeInfo = "\(tag) 截止 \(item.scheduled_date)"
            } else if !item.start_time.isEmpty {
                let endPart = item.end_time.isEmpty ? "" : "–\(item.end_time)"
                timeInfo = "\(item.scheduled_date) \(item.start_time)\(endPart)"
            } else {
                timeInfo = "\(item.scheduled_date) 全天"
            }
            content.body = item.description.isEmpty ? timeInfo : "\(timeInfo)\n\(item.description)"
            content.sound = .default

            let comps = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: fireDate)
            let trigger = UNCalendarNotificationTrigger(dateMatching: comps, repeats: false)
            let req = UNNotificationRequest(
                identifier: "clotho_tsk_\(item.id)",
                content: content,
                trigger: trigger
            )
            try? await center.add(req)
            count += 1
        }

        scheduledCount = count
        let timeFmt = DateFormatter()
        timeFmt.dateFormat = "HH:mm"
        lastSyncText = "已同步 \(count) 条（\(timeFmt.string(from: Date()))）"
    }
}

extension NotificationManager: UNUserNotificationCenterDelegate {
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .sound, .list])
    }
}
