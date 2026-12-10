import Foundation
import SwiftUI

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

    @Published var activeURLString: String {
        didSet {
            UserDefaults.standard.set(activeURLString, forKey: activeURLKey)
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
        }
    }

    @Published var isConnected: Bool = false
    @Published var lastError: String? = nil

    var activeURL: URL? {
        guard !activeURLString.isEmpty else { return nil }
        return URL(string: activeURLString)
    }

    init() {
        let storedActive = UserDefaults.standard.string(forKey: activeURLKey) ?? ""
        self.authToken = UserDefaults.standard.string(forKey: authTokenKey) ?? ""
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
