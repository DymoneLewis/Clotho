import AppKit
import Foundation
import UserNotifications
import WebKit

// MARK: - Helpers

func detectLANIPAddress() -> String? {
    var address: String?
    var ifaddr: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&ifaddr) == 0, let firstAddr = ifaddr else { return nil }
    defer { freeifaddrs(ifaddr) }

    for ptr in sequence(first: firstAddr, next: { $0.pointee.ifa_next }) {
        let flags = Int32(ptr.pointee.ifa_flags)
        let addr = ptr.pointee.ifa_addr.pointee
        if (flags & (IFF_UP | IFF_RUNNING | IFF_LOOPBACK)) == (IFF_UP | IFF_RUNNING),
           addr.sa_family == UInt8(AF_INET) {
            let name = String(cString: ptr.pointee.ifa_name)
            if name.hasPrefix("en") {
                var hostname = [CChar](repeating: 0, count: Int(NI_MAXHOST))
                if getnameinfo(
                    ptr.pointee.ifa_addr,
                    socklen_t(addr.sa_len),
                    &hostname,
                    socklen_t(hostname.count),
                    nil,
                    0,
                    NI_NUMERICHOST
                ) == 0 {
                    address = String(cString: hostname)
                    if name == "en0" { break }
                }
            }
        }
    }
    return address
}

func readDotEnvPort(projectDir: String) -> Int {
    let envPath = (projectDir as NSString).appendingPathComponent(".env")
    guard let content = try? String(contentsOfFile: envPath, encoding: .utf8) else {
        return 8000
    }
    for rawLine in content.components(separatedBy: .newlines) {
        let line = rawLine.trimmingCharacters(in: .whitespaces)
        if line.isEmpty || line.hasPrefix("#") { continue }
        if line.hasPrefix("PORT=") {
            let val = line.dropFirst("PORT=".count)
                .trimmingCharacters(in: CharacterSet(charactersIn: " \"'"))
            if let port = Int(val), port > 0, port < 65536 {
                return port
            }
        }
    }
    return 8000
}

// MARK: - Server Connection Manager (Local-First SQLite Default + Optional Cloud)

let DEFAULT_CLOUD_SERVER_URL = "https://clotho-server.top"
let DESKTOP_STORAGE_MODE_KEY = "clotho_desktop_storage_mode" // "local" (default) | "cloud"

enum DesktopStorageMode: String {
    case local = "local"
    case cloud = "cloud"

    static var current: DesktopStorageMode {
        let raw = (UserDefaults.standard.string(forKey: DESKTOP_STORAGE_MODE_KEY) ?? "local").lowercased()
        return raw == "cloud" ? .cloud : .local
    }

    static func save(_ mode: DesktopStorageMode) {
        UserDefaults.standard.set(mode.rawValue, forKey: DESKTOP_STORAGE_MODE_KEY)
    }
}

func resolveDesktopLocalDataDir() -> String {
    let fm = FileManager.default
    if let appSupport = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first {
        let dir = appSupport.appendingPathComponent("Clotho/data", isDirectory: true).path
        try? fm.createDirectory(atPath: dir, withIntermediateDirectories: true)
        return dir
    }
    let fallback = (NSHomeDirectory() as NSString).appendingPathComponent(".clotho-data")
    try? fm.createDirectory(atPath: fallback, withIntermediateDirectories: true)
    return fallback
}

func isLocalPortAvailable(_ port: Int) -> Bool {
    guard port > 0 && port < 65536 else { return false }
    let sock = socket(AF_INET, SOCK_STREAM, 0)
    if sock < 0 { return false }
    defer { close(sock) }
    var yes: Int32 = 1
    setsockopt(sock, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
    var addr = sockaddr_in()
    addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_port = in_port_t(port).bigEndian
    addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))
    let result = withUnsafePointer(to: &addr) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            bind(sock, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
        }
    }
    return result == 0
}

func findAvailableLocalPort(preferred: Int) -> Int {
    if isLocalPortAvailable(preferred) { return preferred }
    for candidate in (preferred + 1)...min(preferred + 100, 65000) {
        if isLocalPortAvailable(candidate) { return candidate }
    }
    for candidate in 18000...18100 {
        if isLocalPortAvailable(candidate) { return candidate }
    }
    return preferred
}

final class BackendManager {
    let projectDir: String
    private(set) var port: Int
    let storageMode: DesktopStorageMode
    let localDataDir: String
    private(set) var serverURLString: String
    let isRemoteCloud: Bool
    let bundledServerPath: String?
    let bundledFrontendPath: String?
    private var serverProcess: Process?
    private(set) var ownsProcess: Bool = false

    var isStandaloneBundled: Bool {
        bundledServerPath != nil
    }

    var baseURL: URL {
        URL(string: serverURLString) ?? URL(string: DEFAULT_CLOUD_SERVER_URL)!
    }

    var healthURL: URL {
        URL(string: "\(serverURLString)/api/health") ?? URL(string: "\(DEFAULT_CLOUD_SERVER_URL)/api/health")!
    }

    init(projectDir: String, mode: DesktopStorageMode = DesktopStorageMode.current) {
        self.projectDir = projectDir
        self.port = readDotEnvPort(projectDir: projectDir)
        self.storageMode = mode
        self.localDataDir = resolveDesktopLocalDataDir()

        let fm = FileManager.default
        if let resPath = Bundle.main.resourcePath {
            let candidateBin = (resPath as NSString).appendingPathComponent("backend-server/clotho-server")
            let candidateWeb = (resPath as NSString).appendingPathComponent("frontend")
            if fm.isExecutableFile(atPath: candidateBin) {
                self.bundledServerPath = candidateBin
            } else {
                self.bundledServerPath = nil
            }
            if fm.fileExists(atPath: (candidateWeb as NSString).appendingPathComponent("index.html")) {
                self.bundledFrontendPath = candidateWeb
            } else {
                self.bundledFrontendPath = nil
            }
        } else {
            self.bundledServerPath = nil
            self.bundledFrontendPath = nil
        }

        let rawEnv = (ProcessInfo.processInfo.environment["CLOTHO_SERVER_URL"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        var resolved: String
        if !rawEnv.isEmpty {
            resolved = rawEnv
        } else if mode == .cloud {
            resolved = DEFAULT_CLOUD_SERVER_URL
        } else {
            resolved = "http://127.0.0.1:\(self.port)"
        }
        while resolved.hasSuffix("/") {
            resolved.removeLast()
        }
        self.serverURLString = resolved
        let host = URL(string: resolved)?.host ?? ""
        self.isRemoteCloud = !(host == "127.0.0.1" || host == "localhost")
    }

    private lazy var localSession: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.connectionProxyDictionary = [:]
        cfg.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        return URLSession(configuration: cfg)
    }()

    func checkHealth(timeout: TimeInterval = 5.0, completion: @escaping (Bool) -> Void) {
        var req = URLRequest(url: healthURL)
        req.timeoutInterval = timeout
        req.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        let session = isRemoteCloud ? URLSession.shared : localSession
        session.dataTask(with: req) { data, response, error in
            if error == nil,
               let http = response as? HTTPURLResponse,
               http.statusCode == 200,
               let data = data,
               let body = String(data: data, encoding: .utf8),
               body.contains("Clotho") {
                completion(true)
            } else {
                completion(false)
            }
        }.resume()
    }

    func ensureRunning(completion: @escaping (Result<Void, Error>) -> Void) {
        if isRemoteCloud {
            checkHealth(timeout: 6.0) { [weak self] healthy in
                guard let self = self else { return }
                if healthy {
                    DispatchQueue.main.async { completion(.success(())) }
                } else {
                    let err = NSError(
                        domain: "ClothoDesktop",
                        code: 103,
                        userInfo: [
                            NSLocalizedDescriptionKey: "暂时无法连接到云端 Clotho 服务：\(self.serverURLString)\n请检查网络连接或云服务器运行状态，也可点击菜单栏「视图 → 重新连接 / 重启服务」重试。"
                        ]
                    )
                    DispatchQueue.main.async { completion(.failure(err)) }
                }
            }
            return
        }
        checkHealth(timeout: 1.0) { [weak self] healthy in
            guard let self = self else { return }
            if healthy {
                // Attach to existing Clotho server (e.g. started via ./start.sh)
                DispatchQueue.main.async { completion(.success(())) }
                return
            }
            // Pick an available port if the preferred port is occupied by another app
            let freePort = findAvailableLocalPort(preferred: self.port)
            if freePort != self.port {
                self.port = freePort
                self.serverURLString = "http://127.0.0.1:\(freePort)"
            }
            self.startLocalServer(completion: completion)
        }
    }

    func startLocalServer(completion: @escaping (Result<Void, Error>) -> Void) {
        let fm = FileManager.default
        let dataDir = localDataDir
        try? fm.createDirectory(atPath: dataDir, withIntermediateDirectories: true)
        let logPath = (dataDir as NSString).appendingPathComponent("desktop_server.log")
        if !fm.fileExists(atPath: logPath) {
            fm.createFile(atPath: logPath, contents: nil)
        }

        let proc = Process()
        var env = ProcessInfo.processInfo.environment
        env["PYTHONUNBUFFERED"] = "1"
        env["DATA_DIR"] = dataDir
        env["HOST"] = "127.0.0.1"
        env["PORT"] = "\(port)"

        if let bundledBin = bundledServerPath, fm.isExecutableFile(atPath: bundledBin) {
            proc.executableURL = URL(fileURLWithPath: bundledBin)
            proc.arguments = ["--host", "127.0.0.1", "--port", "\(port)"]
            proc.currentDirectoryURL = URL(fileURLWithPath: dataDir)
            if let frontendDir = bundledFrontendPath {
                env["CLOTHO_FRONTEND_DIR"] = frontendDir
            }
        } else {
            let uvicornPath = (projectDir as NSString).appendingPathComponent(".venv/bin/uvicorn")
            guard fm.isExecutableFile(atPath: uvicornPath) else {
                let err = NSError(
                    domain: "ClothoDesktop",
                    code: 101,
                    userInfo: [
                        NSLocalizedDescriptionKey: "未找到内置或本地后端运行环境。\n请重新打包独立版 Clotho.app，或先在项目目录运行 ./start.sh 初始化环境。"
                    ]
                )
                DispatchQueue.main.async { completion(.failure(err)) }
                return
            }
            proc.executableURL = URL(fileURLWithPath: uvicornPath)
            proc.arguments = [
                "backend.main:app",
                "--host", "127.0.0.1",
                "--port", "\(port)"
            ]
            proc.currentDirectoryURL = URL(fileURLWithPath: projectDir)
        }
        proc.environment = env

        if let logHandle = FileHandle(forWritingAtPath: logPath) {
            logHandle.seekToEndOfFile()
            let runtimeTag = isStandaloneBundled ? "standalone-bundled" : "dev-venv"
            let banner = "\n=== Clotho Desktop starting backend (\(runtimeTag)) on 127.0.0.1:\(port) at \(Date()) ===\n"
            if let data = banner.data(using: .utf8) {
                logHandle.write(data)
            }
            proc.standardOutput = logHandle
            proc.standardError = logHandle
        }

        do {
            try proc.run()
            self.serverProcess = proc
            self.ownsProcess = true
        } catch {
            DispatchQueue.main.async { completion(.failure(error)) }
            return
        }

        pollUntilHealthy(attemptsLeft: 60, completion: completion)
    }

    private func pollUntilHealthy(attemptsLeft: Int, completion: @escaping (Result<Void, Error>) -> Void) {
        if let proc = serverProcess, !proc.isRunning {
            let logPath = (localDataDir as NSString).appendingPathComponent("desktop_server.log")
            let err = NSError(
                domain: "ClothoDesktop",
                code: 102,
                userInfo: [
                    NSLocalizedDescriptionKey: "Clotho 本地服务启动失败（退出码 \(proc.terminationStatus)）。\n请查看日志：\(logPath)"
                ]
            )
            DispatchQueue.main.async { completion(.failure(err)) }
            return
        }

        checkHealth(timeout: 0.8) { [weak self] ok in
            guard let self = self else { return }
            if ok {
                DispatchQueue.main.async { completion(.success(())) }
            } else if attemptsLeft <= 1 {
                let logPath = (self.localDataDir as NSString).appendingPathComponent("desktop_server.log")
                let err = NSError(
                    domain: "ClothoDesktop",
                    code: 103,
                    userInfo: [NSLocalizedDescriptionKey: "等待 Clotho 本地服务启动超时，请检查端口 \(self.port) 或查看日志：\(logPath)"]
                )
                DispatchQueue.main.async { completion(.failure(err)) }
            } else {
                DispatchQueue.global().asyncAfter(deadline: .now() + 0.35) {
                    self.pollUntilHealthy(attemptsLeft: attemptsLeft - 1, completion: completion)
                }
            }
        }
    }

    func stopOwnedServer() {
        guard ownsProcess, let proc = serverProcess, proc.isRunning else { return }
        proc.terminate()
        let deadline = Date().addingTimeInterval(2.0)
        while proc.isRunning && Date() < deadline {
            Thread.sleep(forTimeInterval: 0.05)
        }
        if proc.isRunning {
            kill(proc.processIdentifier, SIGKILL)
        }
        serverProcess = nil
        ownsProcess = false
    }

    func restartOwnedServer(completion: @escaping (Result<Void, Error>) -> Void) {
        if ownsProcess {
            stopOwnedServer()
            startLocalServer(completion: completion)
        } else {
            ensureRunning(completion: completion)
        }
    }
}

// MARK: - Main Application Delegate

final class ClothoAppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKDownloadDelegate {
    private var window: NSWindow!
    private var webView: WKWebView!
    private var statusItem: NSStatusItem!
    private var statusInfoMenuItem: NSMenuItem!
    private var localModeMenuItems: [NSMenuItem] = []
    private var cloudModeMenuItems: [NSMenuItem] = []
    private var projectDirPath: String = ""
    private var backend: BackendManager!
    private var currentZoom: CGFloat = 1.0
    private var isQuitting: Bool = false
    private var activeDownloadDestinations: [ObjectIdentifier: URL] = [:]

    private let themeModeKey = "clotho_desktop_theme_mode"
    private let bgEffectKey = "clotho_desktop_bg_effect"

    private func resolveStoredThemeIsDark() -> Bool {
        let mode = (UserDefaults.standard.string(forKey: themeModeKey) ?? "system").lowercased()
        if mode == "dark" { return true }
        if mode == "light" { return false }
        let match = NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua])
        return match == .darkAqua
    }

    private func applyWindowThemeAppearance() {
        let mode = (UserDefaults.standard.string(forKey: themeModeKey) ?? "system").lowercased()
        let isDark = resolveStoredThemeIsDark()
        let isSnow = (UserDefaults.standard.string(forKey: bgEffectKey) ?? "stars") == "snow"
        if mode == "dark" {
            window?.appearance = NSAppearance(named: .darkAqua)
        } else if mode == "light" {
            window?.appearance = NSAppearance(named: .aqua)
        } else {
            window?.appearance = nil
        }
        if isDark {
            window?.backgroundColor = isSnow
                ? NSColor(red: 21/255.0, green: 26/255.0, blue: 36/255.0, alpha: 1.0)
                : NSColor(red: 25/255.0, green: 25/255.0, blue: 25/255.0, alpha: 1.0)
        } else {
            window?.backgroundColor = isSnow
                ? NSColor(red: 246/255.0, green: 250/255.0, blue: 255/255.0, alpha: 1.0)
                : NSColor.white
        }
    }

    private func postNativeNotification(title: String, body: String) {
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { settings in
            let deliver = {
                let content = UNMutableNotificationContent()
                content.title = title
                content.body = body
                content.sound = .default
                let req = UNNotificationRequest(
                    identifier: "clotho_mac_\(UUID().uuidString)",
                    content: content,
                    trigger: UNTimeIntervalNotificationTrigger(timeInterval: 0.2, repeats: false)
                )
                center.add(req, withCompletionHandler: nil)
            }
            if settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional {
                deliver()
            } else if settings.authorizationStatus == .notDetermined {
                center.requestAuthorization(options: [.alert, .sound]) { granted, _ in
                    if granted { deliver() }
                }
            }
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "clothoDesktop", let dict = message.body as? [String: Any] else { return }
        guard let action = dict["action"] as? String else { return }
        if action == "theme" {
            if let mode = dict["mode"] as? String {
                UserDefaults.standard.set(mode, forKey: themeModeKey)
            }
            if let bg = dict["bgEffect"] as? String {
                UserDefaults.standard.set(bg, forKey: bgEffectKey)
            }
            DispatchQueue.main.async {
                self.applyWindowThemeAppearance()
            }
        } else if action == "localNotification" {
            let title = dict["title"] as? String ?? "Clotho 提醒"
            let body = dict["body"] as? String ?? ""
            postNativeNotification(title: title, body: body)
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        projectDirPath = resolveProjectDirectory()
        backend = BackendManager(projectDir: projectDirPath, mode: DesktopStorageMode.current)

        setupMainMenu()
        setupStatusBarItem()
        refreshStorageModeMenuStates()
        setupMainWindow()
        loadSplashHTML(message: backend.isRemoteCloud ? "正在连接云端 Clotho 工作区（\(backend.baseURL.host ?? "clotho-server.top")）…" : "正在启动纯本地 SQLite 工作区…")
        bootBackendAndLoad()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showMainWindow()
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        backend.stopOwnedServer()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        // Keep alive in Dock & Menu Bar so schedule push reminders keep firing
        return false
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if isQuitting { return true }
        window.orderOut(nil)
        return false
    }

    // MARK: Project Directory Discovery

    private func resolveProjectDirectory() -> String {
        if let envDir = ProcessInfo.processInfo.environment["CLOTHO_PROJECT_DIR"],
           FileManager.default.fileExists(atPath: (envDir as NSString).appendingPathComponent("backend/main.py")) {
            return envDir
        }
        if let configured = Bundle.main.object(forInfoDictionaryKey: "ClothoProjectPath") as? String,
           !configured.isEmpty,
           FileManager.default.fileExists(atPath: (configured as NSString).appendingPathComponent("backend/main.py")) {
            return configured
        }
        // Fallback: parent folder of Clotho.app
        let bundleParent = (Bundle.main.bundlePath as NSString).deletingLastPathComponent
        if FileManager.default.fileExists(atPath: (bundleParent as NSString).appendingPathComponent("backend/main.py")) {
            return bundleParent
        }
        return bundleParent
    }

    // MARK: Window & WKWebView Setup

    private func setupMainWindow() {
        let frame = NSRect(x: 0, y: 0, width: 1280, height: 840)
        window = NSWindow(
            contentRect: frame,
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.title = "Clotho"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.minSize = NSSize(width: 860, height: 620)
        window.center()
        window.setFrameAutosaveName("ClothoMainWindow")
        window.delegate = self
        window.isReleasedWhenClosed = false
        window.collectionBehavior = [.fullScreenPrimary]

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.userContentController.add(self, name: "clothoDesktop")
        config.preferences.javaScriptCanOpenWindowsAutomatically = true
        if #available(macOS 13.3, *) {
            config.defaultWebpagePreferences.allowsContentJavaScript = true
        }

        webView = WKWebView(frame: window.contentView!.bounds, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.setValue(false, forKey: "drawsBackground")
        if #available(macOS 13.3, *) {
            webView.isInspectable = true
        }

        window.contentView = webView
        applyWindowThemeAppearance()
        showMainWindow()
    }

    private func showMainWindow() {
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
    }

    private func loadSplashWordmarkDataURI(isDark: Bool) -> String? {
        let filename = isDark ? "ClothoLogo-text-white.png" : "ClothoLogo-text-black.png"
        var candidates: [String] = []
        if let resPath = Bundle.main.resourcePath {
            candidates.append((resPath as NSString).appendingPathComponent("frontend/icons/\(filename)"))
        }
        if !projectDirPath.isEmpty {
            candidates.append((projectDirPath as NSString).appendingPathComponent("frontend/icons/\(filename)"))
        }
        for path in candidates {
            if let data = FileManager.default.contents(atPath: path) {
                return "data:image/png;base64,\(data.base64EncodedString())"
            }
        }
        return nil
    }

    private func loadSplashHTML(message: String, isError: Bool = false) {
        applyWindowThemeAppearance()
        let isDark = resolveStoredThemeIsDark()
        let isSnow = (UserDefaults.standard.string(forKey: bgEffectKey) ?? "stars") == "snow"
        // Exact DESIGN-TOKENS.json v2.0 4-matrix AA palette
        let bgHex = isDark ? (isSnow ? "#151a24" : "#191919") : (isSnow ? "#f6faff" : "#ffffff")
        let cardBg = isDark ? (isSnow ? "rgba(28, 36, 50, 0.90)" : "rgba(34, 34, 36, 0.90)") : (isSnow ? "rgba(252, 253, 255, 0.92)" : "rgba(255, 255, 255, 0.92)")
        let borderCol = isDark ? (isSnow ? "rgba(176, 208, 248, 0.22)" : "rgba(255, 255, 255, 0.18)") : (isSnow ? "rgba(44, 78, 126, 0.20)" : "rgba(60, 60, 67, 0.16)")
        let textCol = isDark ? (isSnow ? "#ebf3ff" : "#f5f5f7") : (isSnow ? "#182334" : "#1d1d1f")
        let mutedCol = isDark ? (isSnow ? "rgba(206, 224, 250, 0.78)" : "rgba(235, 235, 245, 0.74)") : (isSnow ? "rgba(34, 52, 78, 0.80)" : "rgba(42, 42, 48, 0.78)")
        let primaryBg = isDark ? (isSnow ? "#e6f0ff" : "#f5f5f7") : (isSnow ? "#1c2c42" : "#1d1d1f")
        let primaryFg = isDark ? (isSnow ? "#151a24" : "#191919") : (isSnow ? "#f6faff" : "#ffffff")
        let btnBg = isDark ? (isSnow ? "rgba(176, 208, 248, 0.10)" : "rgba(255, 255, 255, 0.08)") : (isSnow ? "rgba(44, 78, 126, 0.06)" : "rgba(0, 0, 0, 0.045)")
        let btnBorder = isDark ? (isSnow ? "rgba(176, 208, 248, 0.30)" : "rgba(255, 255, 255, 0.26)") : (isSnow ? "rgba(44, 78, 126, 0.30)" : "rgba(60, 60, 67, 0.28)")
        let errCol = isDark ? "#ff827a" : "#c41224"

        let safeMsg = message
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\n", with: "<br/>")

        let brandHeaderHTML: String
        if let uri = loadSplashWordmarkDataURI(isDark: isDark) {
            brandHeaderHTML = """
            <img class="wordmark" src="\(uri)" alt="Clotho" />
            """
        } else {
            brandHeaderHTML = """
            <div class="logo" aria-hidden="true">C</div>
            <h2>Clotho</h2>
            """
        }

        let actionsHTML = isError ? """
          <div class="actions">
            <a class="btn primary" href="clotho-action://home">返回主页面</a>
            <a class="btn" href="clotho-action://retry">重新连接</a>
            <a class="btn" href="clotho-action://hard-reload">清缓存重进</a>
          </div>
        """ : """
          <div class="spinner" aria-hidden="true"></div>
        """

        let html = """
        <!doctype html>
        <html lang="zh-CN"><head><meta charset="utf-8"><style>
          :root { color-scheme: \(isDark ? "dark" : "light"); }
          body {
            margin: 0; height: 100vh; display: flex; align-items: center; justify-content: center;
            font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
            background: \(bgHex); color: \(textCol);
            -webkit-font-smoothing: antialiased;
          }
          .card {
            max-width: 460px; width: calc(100% - 48px); padding: 30px 32px; border-radius: 18px;
            background: \(cardBg); border: 1px solid \(borderCol); text-align: center;
            box-shadow: 0 14px 40px rgba(0, 0, 0, \(isDark ? "0.46" : "0.08"));
          }
          .wordmark {
            display: block; height: 48px; width: auto; max-width: 180px; margin: 0 auto 10px;
            object-fit: contain;
          }
          .logo {
            width: 52px; height: 52px; margin: 0 auto 14px; border-radius: 14px;
            background: \(primaryBg); color: \(primaryFg); font-weight: 700; font-size: 24px;
            display: flex; align-items: center; justify-content: center;
          }
          h2 { margin: 0 0 4px; font-size: 19px; font-weight: 700; letter-spacing: -0.015em; }
          .slogan { margin: 0 0 14px; font-size: 12.5px; color: \(mutedCol); }
          p.msg { margin: 0; font-size: 13.5px; color: \(mutedCol); line-height: 1.6; word-break: break-word; }
          p.msg.err { color: \(errCol); }
          .spinner {
            width: 20px; height: 20px; margin: 18px auto 0; border-radius: 50%;
            border: 2px solid \(borderCol); border-top-color: \(primaryBg);
            animation: spin 0.85s linear infinite;
          }
          @keyframes spin { to { transform: rotate(360deg); } }
          .actions {
            margin-top: 20px; display: flex; flex-wrap: wrap; gap: 10px; justify-content: center;
          }
          .btn {
            display: inline-flex; align-items: center; justify-content: center;
            height: 34px; padding: 0 15px; border-radius: 10px; font-size: 13px; font-weight: 600;
            text-decoration: none; color: \(textCol); background: \(btnBg); border: 1px solid \(btnBorder);
            transition: opacity 0.15s ease, transform 0.14s cubic-bezier(0.23, 1, 0.32, 1);
          }
          .btn:hover { opacity: 0.88; }
          .btn:active { transform: scale(0.96); }
          .btn.primary { background: \(primaryBg); color: \(primaryFg); border-color: \(primaryBg); }
          @media (prefers-reduced-motion: reduce) {
            .btn { transition: none; }
          }
        </style></head>
        <body>
          <div class="card">
            \(brandHeaderHTML)
            <div class="slogan">把想法，织进每一天的日程。</div>
            <p class="msg \(isError ? "err" : "")">\(safeMsg)</p>
            \(actionsHTML)
          </div>
        </body></html>
        """
        webView.loadHTMLString(html, baseURL: nil)
    }

    private func bootBackendAndLoad() {
        updateStatusLabel(backend.isRemoteCloud ? "正在连接云端服务…" : "正在启动本地服务…")
        backend.ensureRunning { [weak self] result in
            guard let self = self else { return }
            switch result {
            case .success:
                if self.backend.isRemoteCloud {
                    self.updateStatusLabel("云端已连接 · \(self.backend.baseURL.host ?? "clotho-server.top")")
                } else {
                    let mode = self.backend.ownsProcess ? "内置托管" : "已连接外部服务"
                    self.updateStatusLabel("服务运行中（\(mode) · :\(self.backend.port)）")
                }
                // Clear HTTP disk/memory/SW cache on launch (keeps localStorage login token intact) so cloud updates apply immediately
                let cacheTypes: Set<String> = [
                    WKWebsiteDataTypeDiskCache,
                    WKWebsiteDataTypeMemoryCache,
                    WKWebsiteDataTypeFetchCache,
                    WKWebsiteDataTypeServiceWorkerRegistrations,
                ]
                WKWebsiteDataStore.default().removeData(ofTypes: cacheTypes, modifiedSince: .distantPast) {
                    let req = URLRequest(url: self.backend.baseURL, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData)
                    self.webView.load(req)
                }
            case .failure(let error):
                self.updateStatusLabel(self.backend.isRemoteCloud ? "云端连接失败" : "本地服务启动失败")
                self.loadSplashHTML(message: error.localizedDescription, isError: true)
            }
        }
    }

    private func updateStatusLabel(_ text: String) {
        DispatchQueue.main.async {
            self.statusInfoMenuItem?.title = text
        }
    }

    // MARK: Native Menu Bar (Edit shortcuts + View + Window)

    private func setupMainMenu() {
        let mainMenu = NSMenu()

        // App Menu
        let appMenuItem = NSMenuItem()
        let appMenu = NSMenu(title: "Clotho")
        appMenu.addItem(withTitle: "关于 Clotho", action: #selector(showAboutPanel), keyEquivalent: "")
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "隐藏 Clotho", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        let hideOthers = appMenu.addItem(withTitle: "隐藏其他", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
        hideOthers.keyEquivalentModifierMask = [.command, .option]
        appMenu.addItem(withTitle: "全部显示", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "退出 Clotho", action: #selector(quitApplication), keyEquivalent: "q")
        appMenuItem.submenu = appMenu
        mainMenu.addItem(appMenuItem)

        // Edit Menu (enables Cmd+C/V/X/A/Z inside WKWebView!)
        let editMenuItem = NSMenuItem()
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(NSMenuItem.separator())
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "复制", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu
        mainMenu.addItem(editMenuItem)

        // View Menu
        let viewMenuItem = NSMenuItem()
        let viewMenu = NSMenu(title: "视图")
        let goHome = viewMenu.addItem(withTitle: "返回主页面", action: #selector(goHomePage), keyEquivalent: "H")
        goHome.keyEquivalentModifierMask = [.command, .shift]
        viewMenu.addItem(withTitle: "刷新页面", action: #selector(reloadPage), keyEquivalent: "r")
        let hardReload = viewMenu.addItem(withTitle: "清除缓存并强制刷新", action: #selector(hardReloadPage), keyEquivalent: "r")
        hardReload.keyEquivalentModifierMask = [.command, .shift]
        viewMenu.addItem(NSMenuItem.separator())
        viewMenu.addItem(withTitle: "放大", action: #selector(zoomIn), keyEquivalent: "+")
        viewMenu.addItem(withTitle: "缩小", action: #selector(zoomOut), keyEquivalent: "-")
        viewMenu.addItem(withTitle: "实际大小", action: #selector(zoomReset), keyEquivalent: "0")
        viewMenu.addItem(NSMenuItem.separator())
        viewMenu.addItem(withTitle: "在浏览器中打开", action: #selector(openInBrowser), keyEquivalent: "b")
        viewMenu.addItem(withTitle: "复制访问地址", action: #selector(copyLANURL), keyEquivalent: "")
        viewMenu.addItem(withTitle: "打开本地数据目录", action: #selector(openLocalDataDirectory), keyEquivalent: "")
        viewMenu.addItem(NSMenuItem.separator())
        let mLocal = viewMenu.addItem(withTitle: "存储模式：纯本地 SQLite（默认）", action: #selector(useLocalStorageMode), keyEquivalent: "")
        let mCloud = viewMenu.addItem(withTitle: "存储模式：连接云端服务", action: #selector(useCloudStorageMode), keyEquivalent: "")
        localModeMenuItems.append(mLocal)
        cloudModeMenuItems.append(mCloud)
        viewMenu.addItem(NSMenuItem.separator())
        viewMenu.addItem(withTitle: "重新连接 / 重启服务", action: #selector(restartBackend), keyEquivalent: "")
        viewMenuItem.submenu = viewMenu
        mainMenu.addItem(viewMenuItem)

        // Window Menu
        let winMenuItem = NSMenuItem()
        let winMenu = NSMenu(title: "窗口")
        winMenu.addItem(withTitle: "关闭窗口（保持后台运行）", action: #selector(closeCurrentWindow), keyEquivalent: "w")
        winMenu.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        winMenu.addItem(withTitle: "缩放", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        winMenuItem.submenu = winMenu
        mainMenu.addItem(winMenuItem)

        NSApp.mainMenu = mainMenu
        NSApp.windowsMenu = winMenu
    }

    // MARK: Status Bar Item (Top Mac Menu Bar)

    private func setupStatusBarItem() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let btn = statusItem.button {
            if let sym = NSImage(systemSymbolName: "clock.badge.checkmark", accessibilityDescription: "Clotho") {
                sym.isTemplate = true
                btn.image = sym
            } else {
                btn.title = "C"
            }
            btn.toolTip = "Clotho — 把想法，织进每一天的日程。"
        }

        let menu = NSMenu()
        statusInfoMenuItem = NSMenuItem(title: "正在初始化…", action: nil, keyEquivalent: "")
        statusInfoMenuItem.isEnabled = false
        menu.addItem(statusInfoMenuItem)
        menu.addItem(NSMenuItem.separator())

        menu.addItem(withTitle: "打开 Clotho 桌面窗口", action: #selector(openWindowAction), keyEquivalent: "")
        menu.addItem(withTitle: "返回主页面", action: #selector(goHomePage), keyEquivalent: "")
        menu.addItem(withTitle: "在浏览器中打开 (\(backend.baseURL.host ?? "clotho-server.top"))", action: #selector(openInBrowser), keyEquivalent: "")
        menu.addItem(withTitle: "复制访问地址", action: #selector(copyLANURL), keyEquivalent: "")
        menu.addItem(withTitle: "打开本地数据目录", action: #selector(openLocalDataDirectory), keyEquivalent: "")
        menu.addItem(NSMenuItem.separator())
        let sLocal = menu.addItem(withTitle: "存储模式：纯本地 SQLite（默认）", action: #selector(useLocalStorageMode), keyEquivalent: "")
        let sCloud = menu.addItem(withTitle: "存储模式：连接云端服务", action: #selector(useCloudStorageMode), keyEquivalent: "")
        localModeMenuItems.append(sLocal)
        cloudModeMenuItems.append(sCloud)
        menu.addItem(NSMenuItem.separator())
        menu.addItem(withTitle: "重新连接 / 重启服务", action: #selector(restartBackend), keyEquivalent: "")
        menu.addItem(withTitle: "退出 Clotho", action: #selector(quitApplication), keyEquivalent: "")
        statusItem.menu = menu
    }

    // MARK: Actions

    @objc private func openWindowAction() {
        showMainWindow()
    }

    @objc private func closeCurrentWindow() {
        window.orderOut(nil)
    }

    @objc private func goHomePage() {
        showMainWindow()
        let req = URLRequest(url: backend.baseURL, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData)
        webView.load(req)
    }

    @objc private func reloadPage() {
        if webView.url == nil || webView.url?.scheme == "about" {
            goHomePage()
            return
        }
        webView.reloadFromOrigin()
    }

    @objc private func hardReloadPage() {
        let types: Set<String> = [
            WKWebsiteDataTypeDiskCache,
            WKWebsiteDataTypeMemoryCache,
            WKWebsiteDataTypeFetchCache,
            WKWebsiteDataTypeServiceWorkerRegistrations,
        ]
        WKWebsiteDataStore.default().removeData(ofTypes: types, modifiedSince: .distantPast) { [weak self] in
            guard let self = self else { return }
            let req = URLRequest(url: self.backend.baseURL, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData)
            self.webView.load(req)
        }
    }

    @objc private func zoomIn() {
        currentZoom = min(1.5, currentZoom + 0.1)
        webView.pageZoom = currentZoom
    }

    @objc private func zoomOut() {
        currentZoom = max(0.75, currentZoom - 0.1)
        webView.pageZoom = currentZoom
    }

    @objc private func zoomReset() {
        currentZoom = 1.0
        webView.pageZoom = 1.0
    }

    @objc private func openInBrowser() {
        NSWorkspace.shared.open(backend.baseURL)
    }

    @objc private func openLocalDataDirectory() {
        let dirURL = URL(fileURLWithPath: backend.localDataDir, isDirectory: true)
        try? FileManager.default.createDirectory(at: dirURL, withIntermediateDirectories: true)
        NSWorkspace.shared.open(dirURL)
    }

    @objc private func copyLANURL() {
        let urlStr = backend.isRemoteCloud ? backend.serverURLString : "http://\(detectLANIPAddress() ?? "127.0.0.1"):\(backend.port)"
        let pb = NSPasteboard.general
        pb.clearContents()
        pb.setString(urlStr, forType: .string)

        let prevStatus = statusInfoMenuItem?.title ?? ""
        updateStatusLabel("已复制访问地址：\(urlStr)")
        postNativeNotification(title: "已复制 Clotho 访问地址", body: "\(urlStr)（可在浏览器或 iPhone 端直接打开）")
        DispatchQueue.main.asyncAfter(deadline: .now() + 3.0) { [weak self] in
            if !prevStatus.isEmpty {
                self?.updateStatusLabel(prevStatus)
            }
        }
    }

    private func refreshStorageModeMenuStates() {
        let isCloud = backend.isRemoteCloud
        localModeMenuItems.forEach { $0.state = isCloud ? .off : .on }
        cloudModeMenuItems.forEach { $0.state = isCloud ? .on : .off }
    }

    @objc private func useLocalStorageMode() {
        switchStorageMode(to: .local)
    }

    @objc private func useCloudStorageMode() {
        switchStorageMode(to: .cloud)
    }

    private func switchStorageMode(to mode: DesktopStorageMode) {
        DesktopStorageMode.save(mode)
        backend.stopOwnedServer()
        backend = BackendManager(projectDir: projectDirPath, mode: mode)
        refreshStorageModeMenuStates()
        loadSplashHTML(message: mode == .cloud ? "正在切换至云端 Clotho 服务…" : "正在切换至纯本地 SQLite 数据库（~/Library/Application Support/Clotho/data）…")
        bootBackendAndLoad()
    }

    @objc private func restartBackend() {
        loadSplashHTML(message: backend.isRemoteCloud ? "正在重新连接云端 Clotho 服务…" : "正在重启 Clotho 本地服务…")
        backend.restartOwnedServer { [weak self] result in
            guard let self = self else { return }
            switch result {
            case .success:
                if self.backend.isRemoteCloud {
                    self.updateStatusLabel("云端已连接 · \(self.backend.baseURL.host ?? "clotho-server.top")")
                } else {
                    let mode = self.backend.ownsProcess ? "内置托管" : "已连接外部服务"
                    self.updateStatusLabel("服务运行中（\(mode) · :\(self.backend.port)）")
                }
                self.webView.load(URLRequest(url: self.backend.baseURL))
            case .failure(let error):
                self.updateStatusLabel("连接失败")
                self.loadSplashHTML(message: error.localizedDescription, isError: true)
            }
        }
    }

    @objc private func showAboutPanel() {
        let alert = NSAlert()
        let runtimeDesc = backend.isRemoteCloud
            ? "云端服务（\(backend.serverURLString)）"
            : (backend.isStandaloneBundled
                ? "内置独立本地服务（\(backend.serverURLString)）"
                : "开发模式本地服务（\(backend.serverURLString)）")
        alert.messageText = "Clotho"
        alert.informativeText = """
        把想法，织进每一天的日程。
        Weave your ideas into every day.

        运行模式：\(runtimeDesc)
        本地数据：\(backend.localDataDir)

        关闭窗口时应用会保留在顶部菜单栏与程序坞中，随时点击即可呼出工作区。
        """
        alert.alertStyle = .informational
        alert.addButton(withTitle: "关闭")
        alert.runModal()
    }

    @objc private func quitApplication() {
        isQuitting = true
        backend.stopOwnedServer()
        NSApp.terminate(nil)
    }

    // MARK: WKNavigationDelegate & WKUIDelegate

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }
        if url.scheme == "clotho-action" {
            let action = url.host ?? ""
            DispatchQueue.main.async {
                if action == "home" {
                    self.goHomePage()
                } else if action == "retry" {
                    self.restartBackend()
                } else if action == "hard-reload" {
                    self.hardReloadPage()
                }
            }
            decisionHandler(.cancel)
            return
        }
        let host = url.host ?? ""
        let targetHost = backend.baseURL.host ?? "clotho-server.top"
        let isAppHost = host == targetHost
            || host.hasSuffix(".\(targetHost)")
            || targetHost.hasSuffix(".\(host)")
            || host == "127.0.0.1"
            || host == "localhost"
            || url.scheme == "about"
            || url.scheme == "data"
        if !isAppHost && (url.scheme == "http" || url.scheme == "https") {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if let http = navigationResponse.response as? HTTPURLResponse,
           let disp = http.value(forHTTPHeaderField: "Content-Disposition"),
           disp.lowercased().contains("attachment") {
            decisionHandler(.download)
            return
        }
        if !navigationResponse.canShowMIMEType {
            decisionHandler(.download)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let downloadsDir = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
        let savePanel = NSSavePanel()
        savePanel.directoryURL = downloadsDir
        savePanel.nameFieldStringValue = suggestedFilename.isEmpty ? "clotho-export.bin" : suggestedFilename
        savePanel.canCreateDirectories = true
        savePanel.beginSheetModal(for: window) { [weak self] resp in
            guard resp == .OK, let dest = savePanel.url else {
                completionHandler(nil)
                return
            }
            try? FileManager.default.removeItem(at: dest)
            self?.activeDownloadDestinations[ObjectIdentifier(download)] = dest
            completionHandler(dest)
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        let key = ObjectIdentifier(download)
        let dest = activeDownloadDestinations.removeValue(forKey: key)
        if let dest = dest {
            postNativeNotification(title: "Clotho 导出完成", body: "已保存至：\(dest.lastPathComponent)")
            NSWorkspace.shared.activateFileViewerSelecting([dest])
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        activeDownloadDestinations.removeValue(forKey: ObjectIdentifier(download))
        postNativeNotification(title: "Clotho 文件下载失败", body: error.localizedDescription)
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { resp in
            completionHandler(resp == .OK ? panel.urls : nil)
        }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url {
            NSWorkspace.shared.open(url)
        }
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = "Clotho 提示"
        alert.informativeText = message
        alert.addButton(withTitle: "确定")
        alert.beginSheetModal(for: window) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = "确认继续操作？"
        alert.informativeText = message
        alert.addButton(withTitle: "继续")
        alert.addButton(withTitle: "取消")
        alert.beginSheetModal(for: window) { resp in
            completionHandler(resp == .alertFirstButtonReturn)
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let nsErr = error as NSError
        if nsErr.code == NSURLErrorCancelled { return }
        loadSplashHTML(message: "无法连接到 Clotho 服务（\(backend.serverURLString)：\(error.localizedDescription)）。\n你可以点击下方「返回主页面」或「重新连接」立即恢复。", isError: true)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        let nsErr = error as NSError
        if nsErr.code == NSURLErrorCancelled { return }
        loadSplashHTML(message: "页面加载发生错误：\(error.localizedDescription)\n点击下方按钮即可返回主页面或重试。", isError: true)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        loadSplashHTML(message: "页面渲染进程意外中断，点击下方「返回主页面」即可恢复工作区。", isError: true)
    }
}

// MARK: - Entry Point

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = ClothoAppDelegate()
app.delegate = delegate
app.run()
