import SwiftUI
import UIKit
import WebKit

struct ClothoWebView: UIViewRepresentable {
    let url: URL
    let reloadToken: UUID
    @ObservedObject var serverStore: ServerStore
    @ObservedObject var notificationManager: NotificationManager
    var onOpenServerSettings: () -> Void
    var onLoadError: (String?) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        config.defaultWebpagePreferences.allowsContentJavaScript = true

        let contentController = WKUserContentController()
        contentController.add(context.coordinator, name: "clothoNative")
        config.userContentController = contentController

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        webView.scrollView.bounces = true
        webView.scrollView.alwaysBounceHorizontal = false
        webView.scrollView.showsHorizontalScrollIndicator = false
        webView.scrollView.decelerationRate = .normal
        webView.isOpaque = false
        let bgCol = serverStore.currentCanvasUIColor
        webView.backgroundColor = bgCol
        webView.scrollView.backgroundColor = bgCol

        // Native iOS pull-to-refresh (auto-disabled while web modals/drawers are open)
        let refresh = UIRefreshControl()
        refresh.addTarget(context.coordinator, action: #selector(Coordinator.handlePullToRefresh(_:)), for: .valueChanged)
        webView.scrollView.refreshControl = refresh
        context.coordinator.refreshControl = refresh

        context.coordinator.webView = webView
        context.coordinator.loadInitialURL(url)
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {
        context.coordinator.parent = self
        let bgCol = serverStore.currentCanvasUIColor
        if uiView.backgroundColor != bgCol {
            uiView.backgroundColor = bgCol
            uiView.scrollView.backgroundColor = bgCol
        }
        if context.coordinator.lastURL != url || context.coordinator.lastReloadToken != reloadToken {
            context.coordinator.lastReloadToken = reloadToken
            context.coordinator.loadInitialURL(url)
        }
        if let deepLink = serverStore.pendingDeepLink, !deepLink.isEmpty {
            context.coordinator.dispatchDeepLink(deepLink)
        }
    }

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        uiView.configuration.userContentController.removeScriptMessageHandler(forName: "clothoNative")
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        var parent: ClothoWebView
        weak var webView: WKWebView?
        weak var refreshControl: UIRefreshControl?
        var lastURL: URL?
        var lastReloadToken: UUID?
        var hasFinishedInitialLoad: Bool = false

        init(_ parent: ClothoWebView) {
            self.parent = parent
            self.lastReloadToken = parent.reloadToken
        }

        func loadInitialURL(_ targetURL: URL) {
            lastURL = targetURL
            hasFinishedInitialLoad = false
            let req = URLRequest(url: targetURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
            webView?.load(req)
        }

        func dispatchDeepLink(_ rawURL: String) {
            guard hasFinishedInitialLoad, let wv = webView else { return }
            let escaped = rawURL
                .replacingOccurrences(of: "\\", with: "\\\\")
                .replacingOccurrences(of: "'", with: "\\'")
            wv.evaluateJavaScript("window.ClothoNativeBridge && window.ClothoNativeBridge.handleDeepLink('\(escaped)');")
            Task { @MainActor in
                if parent.serverStore.pendingDeepLink == rawURL {
                    parent.serverStore.pendingDeepLink = nil
                }
            }
        }

        @objc func handlePullToRefresh(_ sender: UIRefreshControl) {
            webView?.reloadFromOrigin()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) {
                sender.endRefreshing()
            }
        }

        // MARK: WKScriptMessageHandler (JS -> Native iOS Bridge)
        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == "clothoNative",
                  let body = message.body as? [String: Any],
                  let action = body["action"] as? String else {
                return
            }

            Task { @MainActor in
                switch action {
                case "authToken":
                    let token = body["token"] as? String ?? ""
                    parent.serverStore.authToken = token
                    if !token.isEmpty {
                        parent.notificationManager.syncFromBackend(store: parent.serverStore)
                    }
                case "syncReminders":
                    parent.notificationManager.syncFromBackend(store: parent.serverStore)
                case "refreshWidgets":
                    ClothoSharedStore.refreshInBackground()
                case "modalState":
                    let isOpen = (body["open"] as? Bool) ?? false
                    if isOpen {
                        webView?.scrollView.refreshControl = nil
                    } else if let rc = refreshControl, webView?.scrollView.refreshControl == nil {
                        webView?.scrollView.refreshControl = rc
                    }
                case "localNotification":
                    let title = body["title"] as? String ?? "Clotho 提醒"
                    let msgBody = body["body"] as? String ?? ""
                    parent.notificationManager.presentImmediateNotification(title: title, body: msgBody)
                case "haptic":
                    let style = body["style"] as? String ?? "light"
                    switch style {
                    case "success":
                        UINotificationFeedbackGenerator().notificationOccurred(.success)
                    case "medium":
                        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                    default:
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    }
                case "theme":
                    let mode = body["mode"] as? String
                    let resolved = body["resolved"] as? String
                    let bgEffect = body["bgEffect"] as? String
                    parent.serverStore.applyWebTheme(mode: mode, resolved: resolved, bgEffect: bgEffect)
                    let bgCol = parent.serverStore.currentCanvasUIColor
                    webView?.backgroundColor = bgCol
                    webView?.scrollView.backgroundColor = bgCol
                case "openServerSettings":
                    parent.onOpenServerSettings()
                default:
                    break
                }
            }
        }

        // MARK: WKNavigationDelegate
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            hasFinishedInitialLoad = true
            Task { @MainActor in
                parent.serverStore.isConnected = true
                parent.onLoadError(nil)
                if let pending = parent.serverStore.pendingDeepLink, !pending.isEmpty {
                    dispatchDeepLink(pending)
                }
            }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            let nsErr = error as NSError
            if nsErr.code == NSURLErrorCancelled { return }
            Task { @MainActor in
                parent.serverStore.isConnected = false
                parent.onLoadError(error.localizedDescription)
            }
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let target = navigationAction.request.url else {
                decisionHandler(.allow)
                return
            }
            if let baseHost = parent.url.host, let targetHost = target.host {
                let isSameDomain = targetHost == baseHost
                    || targetHost.hasSuffix(".\(baseHost)")
                    || baseHost.hasSuffix(".\(targetHost)")
                if !isSameDomain && (target.scheme == "http" || target.scheme == "https") {
                    UIApplication.shared.open(target)
                    decisionHandler(.cancel)
                    return
                }
            }
            decisionHandler(.allow)
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let target = navigationAction.request.url {
                UIApplication.shared.open(target)
            }
            return nil
        }

        // MARK: WKUIDelegate (Native iOS Alert & Confirm dialogs)
        private func topViewController() -> UIViewController? {
            guard let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
                  let root = scene.windows.first(where: { $0.isKeyWindow })?.rootViewController else {
                return nil
            }
            var top = root
            while let presented = top.presentedViewController {
                top = presented
            }
            return top
        }

        func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
            let alert = UIAlertController(title: "Clotho", message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "确定", style: .default) { _ in completionHandler() })
            topViewController()?.present(alert, animated: true) ?? completionHandler()
        }

        func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
            let alert = UIAlertController(title: "确认继续操作？", message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(false) })
            alert.addAction(UIAlertAction(title: "继续", style: .destructive) { _ in completionHandler(true) })
            topViewController()?.present(alert, animated: true) ?? completionHandler(false)
        }
    }
}
