import SwiftUI

@main
struct ClothoIOSApp: App {
    @StateObject private var serverStore = ServerStore()
    @StateObject private var notificationManager = NotificationManager()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(serverStore)
                .environmentObject(notificationManager)
                .onAppear {
                    notificationManager.refreshAuthorizationStatus()
                }
                .onChange(of: scenePhase) { newPhase in
                    if newPhase == .active || newPhase == .background {
                        notificationManager.syncFromBackend(store: serverStore)
                        ClothoSharedStore.refreshInBackground()
                    }
                }
                .onOpenURL { url in
                    if url.scheme?.lowercased() == "clotho" {
                        serverStore.pendingDeepLink = url.absoluteString
                    }
                }
        }
    }
}
