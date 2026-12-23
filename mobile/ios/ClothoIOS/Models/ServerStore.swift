import Foundation
import SwiftUI
import UIKit

/// Shared DESIGN-TOKENS.json v2.0 theme palette for Clotho iOS native chrome
struct ClothoTheme {
    let isDark: Bool
    let isSnow: Bool

    var canvasUIColor: UIColor {
        if isDark {
            return isSnow
                ? UIColor(red: 21/255.0, green: 26/255.0, blue: 36/255.0, alpha: 1.0) // #151a24
                : UIColor(red: 25/255.0, green: 25/255.0, blue: 25/255.0, alpha: 1.0) // #191919
        }
        return isSnow
            ? UIColor(red: 246/255.0, green: 250/255.0, blue: 255/255.0, alpha: 1.0) // #f6faff
            : UIColor.white                                                          // #ffffff
    }

    var canvasColor: Color { Color(uiColor: canvasUIColor) }

    var surfaceColor: Color {
        if isDark {
            return isSnow
                ? Color(red: 28/255.0, green: 36/255.0, blue: 50/255.0) // #1c2432
                : Color(red: 34/255.0, green: 34/255.0, blue: 36/255.0) // #222224
        }
        return isSnow
            ? Color(red: 252/255.0, green: 253/255.0, blue: 255/255.0) // #fcfdff
            : Color.white
    }

    var primaryFill: Color {
        if isDark {
            return isSnow
                ? Color(red: 230/255.0, green: 240/255.0, blue: 255/255.0) // #e6f0ff
                : Color(red: 245/255.0, green: 245/255.0, blue: 247/255.0) // #f5f5f7
        }
        return isSnow
            ? Color(red: 28/255.0, green: 44/255.0, blue: 66/255.0)  // #1c2c42
            : Color(red: 29/255.0, green: 29/255.0, blue: 31/255.0) // #1d1d1f
    }

    var primaryInk: Color {
        if isDark {
            return isSnow
                ? Color(red: 21/255.0, green: 26/255.0, blue: 36/255.0) // #151a24
                : Color(red: 25/255.0, green: 25/255.0, blue: 25/255.0) // #191919
        }
        return isSnow
            ? Color(red: 246/255.0, green: 250/255.0, blue: 255/255.0) // #f6faff
            : Color.white
    }

    var textStrong: Color {
        if isDark {
            return isSnow ? Color(red: 247/255.0, green: 251/255.0, blue: 255/255.0) : .white
        }
        return isSnow
            ? Color(red: 14/255.0, green: 24/255.0, blue: 38/255.0)
            : Color(red: 17/255.0, green: 17/255.0, blue: 19/255.0)
    }
}

struct SavedServer: Identifiable, Codable, Equatable {
    var id: String { url }
    var name: String
    var url: String
    var lastConnectedAt: Date
}

@MainActor
final class ServerStore: ObservableObject {
    static let defaultCloudURL = "https://clotho-server.top"
    static let defaultCloudName = "Clotho 云端服务"

    private let activeURLKey = "clotho_ios_active_server_url"
    private let savedServersKey = "clotho_ios_saved_servers"
    private let authTokenKey = "clotho_ios_auth_token"
    private let cloudMigratedKey = "clotho_ios_migrated_cloud_clotho_server_top_v1"
    private let themeModeKey = "clotho_ios_theme_mode"
    private let resolvedThemeKey = "clotho_ios_resolved_theme"
    private let bgEffectKey = "clotho_ios_bg_effect"

    @Published var themeMode: String = "system"
    @Published var resolvedTheme: String = "light"
    @Published var bgEffect: String = "stars"

    var preferredColorScheme: ColorScheme? {
        switch themeMode {
        case "dark": return .dark
        case "light": return .light
        default: return nil
        }
    }

    func activeTheme(for colorScheme: ColorScheme) -> ClothoTheme {
        let dark: Bool
        switch themeMode {
        case "dark": dark = true
        case "light": dark = false
        default: dark = (colorScheme == .dark)
        }
        return ClothoTheme(isDark: dark, isSnow: bgEffect == "snow")
    }

    var currentCanvasUIColor: UIColor {
        let dark: Bool
        switch themeMode {
        case "dark": dark = true
        case "light": dark = false
        default: dark = (resolvedTheme == "dark")
        }
        return ClothoTheme(isDark: dark, isSnow: bgEffect == "snow").canvasUIColor
    }

    func applyWebTheme(mode: String?, resolved: String?, bgEffect: String?) {
        if let m = mode, ["light", "dark", "system"].contains(m) {
            self.themeMode = m
            UserDefaults.standard.set(m, forKey: themeModeKey)
            ClothoSharedStore.themeMode = m
        }
        if let r = resolved, ["light", "dark"].contains(r) {
            self.resolvedTheme = r
            UserDefaults.standard.set(r, forKey: resolvedThemeKey)
            ClothoSharedStore.resolvedTheme = r
        }
        if let bg = bgEffect, ["stars", "snow", "off"].contains(bg) {
            self.bgEffect = bg
            UserDefaults.standard.set(bg, forKey: bgEffectKey)
            ClothoSharedStore.bgEffect = bg
        }
        ClothoSharedStore.reloadAllWidgets()
    }

    @Published var activeURLString: String {
        didSet {
            UserDefaults.standard.set(activeURLString, forKey: activeURLKey)
            ClothoSharedStore.serverURL = activeURLString
            ClothoSharedStore.refreshInBackground()
        }
    }

    @Published var savedServers: [SavedServer] = [] {
        didSet {
            if let data = try? JSONEncoder().encode(savedServers) {
                UserDefaults.standard.set(data, forKey: savedServersKey)
            }
        }
    }

    @Published var authToken: String {
        didSet {
            UserDefaults.standard.set(authToken, forKey: authTokenKey)
            ClothoSharedStore.authToken = authToken
            ClothoSharedStore.refreshInBackground()
        }
    }

    @Published var pendingDeepLink: String? = nil

    @Published var isConnected: Bool = false
    @Published var lastError: String? = nil

    var activeURL: URL? {
        guard !activeURLString.isEmpty else { return nil }
        return URL(string: activeURLString)
    }

    init() {
        let storedActive = UserDefaults.standard.string(forKey: activeURLKey) ?? ""
        self.authToken = UserDefaults.standard.string(forKey: authTokenKey) ?? ""
        self.themeMode = UserDefaults.standard.string(forKey: themeModeKey) ?? "system"
        self.resolvedTheme = UserDefaults.standard.string(forKey: resolvedThemeKey) ?? "light"
        self.bgEffect = UserDefaults.standard.string(forKey: bgEffectKey) ?? "stars"
        var loadedServers: [SavedServer] = []
        if let data = UserDefaults.standard.data(forKey: savedServersKey),
           let decoded = try? JSONDecoder().decode([SavedServer].self, from: data) {
            loadedServers = decoded
        }

        // Default & one-time migrate to cloud server https://clotho-server.top
        let migrated = UserDefaults.standard.bool(forKey: cloudMigratedKey)
        if !migrated || storedActive.isEmpty {
            self.activeURLString = Self.defaultCloudURL
            UserDefaults.standard.set(Self.defaultCloudURL, forKey: activeURLKey)
            UserDefaults.standard.set(true, forKey: cloudMigratedKey)
        } else {
            self.activeURLString = storedActive
        }

        if !loadedServers.contains(where: { $0.url == Self.defaultCloudURL }) {
            loadedServers.insert(
                SavedServer(name: Self.defaultCloudName, url: Self.defaultCloudURL, lastConnectedAt: Date()),
                at: 0
            )
        }
        self.savedServers = loadedServers

        // Mirror existing credentials & theme into App Group container for WidgetKit extension
        ClothoSharedStore.serverURL = self.activeURLString
        ClothoSharedStore.authToken = self.authToken
        ClothoSharedStore.themeMode = self.themeMode
        ClothoSharedStore.resolvedTheme = self.resolvedTheme
        ClothoSharedStore.bgEffect = self.bgEffect
    }

    static func normalizeURL(_ raw: String) -> String? {
        var trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return nil }
        if !trimmed.hasPrefix("http://") && !trimmed.hasPrefix("https://") {
            let isLocalHostOrIP = trimmed.hasPrefix("localhost")
                || trimmed.hasPrefix("127.")
                || trimmed.hasPrefix("192.168.")
                || trimmed.hasPrefix("10.")
                || trimmed.hasPrefix("172.")
            trimmed = isLocalHostOrIP ? "http://\(trimmed)" : "https://\(trimmed)"
        }
        while trimmed.hasSuffix("/") {
            trimmed.removeLast()
        }
        guard let url = URL(string: trimmed), url.host != nil else {
            return nil
        }
        return trimmed
    }

    func verifyAndSelect(rawURL: String, friendlyName: String? = nil) async -> Result<String, Error> {
        guard let normalized = Self.normalizeURL(rawURL),
              let healthURL = URL(string: "\(normalized)/api/health") else {
            return .failure(NSError(domain: "ClothoIOS", code: 1, userInfo: [NSLocalizedDescriptionKey: "地址格式无效，请输入如 https://clotho-server.top 或局域网地址"]))
        }

        var req = URLRequest(url: healthURL)
        req.timeoutInterval = 5.0
        req.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData

        do {
            let (data, resp) = try await URLSession.shared.data(for: req)
            guard let http = resp as? HTTPURLResponse, http.statusCode == 200 else {
                throw NSError(domain: "ClothoIOS", code: 2, userInfo: [NSLocalizedDescriptionKey: "服务未正常响应，请检查网络连接或服务器运行状态"])
            }
            if let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               (json["ok"] as? Bool) != true {
                throw NSError(domain: "ClothoIOS", code: 3, userInfo: [NSLocalizedDescriptionKey: "该地址不是有效的 Clotho 服务"])
            }

            let label = friendlyName?.trimmingCharacters(in: .whitespacesAndNewlines)
            let resolvedName = (label?.isEmpty == false ? label! : (URL(string: normalized)?.host ?? normalized))
            upsertSavedServer(name: resolvedName, url: normalized)
            activeURLString = normalized
            isConnected = true
            lastError = nil
            return .success(normalized)
        } catch {
            return .failure(error)
        }
    }

    func upsertSavedServer(name: String, url: String) {
        var list = savedServers.filter { $0.url != url }
        list.insert(SavedServer(name: name, url: url, lastConnectedAt: Date()), at: 0)
        savedServers = Array(list.prefix(8))
    }

    func removeServer(_ server: SavedServer) {
        savedServers.removeAll { $0.url == server.url }
        if activeURLString == server.url {
            activeURLString = savedServers.first?.url ?? ""
        }
    }
}
