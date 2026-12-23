import Foundation
import WidgetKit

/// App Group shared persistence & lightweight API client used by both ClothoIOS and ClothoWidgetExtension.
enum ClothoSharedStore {
    static let appGroupID = "group.com.dymone.clotho.ios"
    static let defaultCloudURL = "https://clotho-server.top"

    private static let serverURLKey = "clotho_shared_server_url"
    private static let authTokenKey = "clotho_shared_auth_token"
    private static let themeModeKey = "clotho_shared_theme_mode"
    private static let resolvedThemeKey = "clotho_shared_resolved_theme"
    private static let bgEffectKey = "clotho_shared_bg_effect"
    private static let snapshotFileName = "widget_snapshot.json"

    static var defaults: UserDefaults {
        UserDefaults(suiteName: appGroupID) ?? .standard
    }

    static var containerURL: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupID)
    }

    // MARK: - Shared Credentials & Theme

    static var serverURL: String {
        get {
            let v = defaults.string(forKey: serverURLKey)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return v.isEmpty ? defaultCloudURL : v
        }
        set {
            defaults.set(newValue.trimmingCharacters(in: .whitespacesAndNewlines), forKey: serverURLKey)
        }
    }

    static var authToken: String {
        get { defaults.string(forKey: authTokenKey) ?? "" }
        set { defaults.set(newValue, forKey: authTokenKey) }
    }

    static var themeMode: String {
        get { defaults.string(forKey: themeModeKey) ?? "system" }
        set { defaults.set(newValue, forKey: themeModeKey) }
    }

    static var resolvedTheme: String {
        get { defaults.string(forKey: resolvedThemeKey) ?? "light" }
        set { defaults.set(newValue, forKey: resolvedThemeKey) }
    }

    static var bgEffect: String {
        get { defaults.string(forKey: bgEffectKey) ?? "stars" }
        set { defaults.set(newValue, forKey: bgEffectKey) }
    }

    static var isLoggedIn: Bool {
        !authToken.isEmpty && !serverURL.isEmpty
    }

    // MARK: - Snapshot File Cache (Offline / Low-Memory Safe)

    private static var snapshotURL: URL? {
        containerURL?.appendingPathComponent(snapshotFileName)
    }

    static func saveSnapshot(_ summary: WidgetSummaryResponse) {
        guard let url = snapshotURL,
              let data = try? JSONEncoder().encode(summary) else {
            return
        }
        try? data.write(to: url, options: .atomic)
    }

    static func loadCachedSnapshot() -> WidgetSummaryResponse? {
        guard let url = snapshotURL,
              let data = try? Data(contentsOf: url),
              let decoded = try? JSONDecoder().decode(WidgetSummaryResponse.self, from: data) else {
            return nil
        }
        return decoded
    }

    static func reloadAllWidgets() {
        WidgetCenter.shared.reloadAllTimelines()
    }

    // MARK: - Lightweight Network Operations

    static func fetchWidgetSummary() async -> WidgetSummaryResponse? {
        let base = serverURL
        let token = authToken
        guard !base.isEmpty, !token.isEmpty,
              let url = URL(string: "\(base)/api/mobile/widget-summary") else {
            return nil
        }

        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.timeoutInterval = 8.0
        req.cachePolicy = .reloadIgnoringLocalCacheData
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("ClothoApp", forHTTPHeaderField: "X-Requested-With")

        do {
            let (data, resp) = try await URLSession.shared.data(for: req)
            guard let http = resp as? HTTPURLResponse, http.statusCode == 200 else {
                return nil
            }
            let decoded = try JSONDecoder().decode(WidgetSummaryResponse.self, from: data)
            saveSnapshot(decoded)
            return decoded
        } catch {
            return nil
        }
    }

    static func completeTask(taskID: String) async -> WidgetSummaryResponse? {
        let base = serverURL
        let token = authToken
        guard !base.isEmpty, !token.isEmpty, !taskID.isEmpty,
              let url = URL(string: "\(base)/api/mobile/widget-complete-task") else {
            return nil
        }

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 8.0
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("ClothoApp", forHTTPHeaderField: "X-Requested-With")

        let body: [String: String] = [
            "task_id": taskID,
            "note": "桌面小组件快捷完成",
        ]
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)

        do {
            let (data, resp) = try await URLSession.shared.data(for: req)
            guard let http = resp as? HTTPURLResponse, http.statusCode == 200 else {
                return nil
            }
            let decoded = try JSONDecoder().decode(WidgetCompleteTaskResponse.self, from: data)
            saveSnapshot(decoded.summary)
            reloadAllWidgets()
            return decoded.summary
        } catch {
            return nil
        }
    }

    static func logQuickLifeState(
        rawText: String,
        energy: Int? = nil,
        stress: Int? = nil,
        recovery: Int? = nil,
        moodTags: [String] = []
    ) async -> Bool {
        let base = serverURL
        let token = authToken
        guard !base.isEmpty, !token.isEmpty,
              let url = URL(string: "\(base)/api/life-state/logs") else {
            return false
        }

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 8.0
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("ClothoApp", forHTTPHeaderField: "X-Requested-With")

        var payload: [String: Any] = [
            "raw_text": rawText,
            "auto_extract": true,
            "use_llm": false,
            "source": "active",
        ]
        if let energy { payload["energy"] = energy }
        if let stress { payload["stress"] = stress }
        if let recovery { payload["recovery"] = recovery }
        if !moodTags.isEmpty { payload["mood_tags"] = moodTags }
        req.httpBody = try? JSONSerialization.data(withJSONObject: payload)

        do {
            let (_, resp) = try await URLSession.shared.data(for: req)
            guard let http = resp as? HTTPURLResponse, http.statusCode == 200 else {
                return false
            }
            _ = await fetchWidgetSummary()
            reloadAllWidgets()
            return true
        } catch {
            return false
        }
    }

    static func refreshInBackground() {
        Task {
            _ = await fetchWidgetSummary()
            reloadAllWidgets()
        }
    }
}
