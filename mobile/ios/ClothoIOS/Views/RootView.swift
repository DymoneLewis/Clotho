import SwiftUI

struct RootView: View {
    @EnvironmentObject var serverStore: ServerStore
    @EnvironmentObject var notificationManager: NotificationManager

    @State private var showServerSheet: Bool = false
    @State private var loadError: String? = nil
    @State private var reloadToken: UUID = UUID()

    var body: some View {
        Group {
            if let url = serverStore.activeURL {
                ZStack {
                    ClothoWebView(
                        url: url,
                        reloadToken: reloadToken,
                        serverStore: serverStore,
                        notificationManager: notificationManager,
                        onOpenServerSettings: {
                            showServerSheet = true
                        },
                        onLoadError: { err in
                            loadError = err
                        }
                    )
                    .ignoresSafeArea(edges: .bottom)

                    if let err = loadError {
                        VStack(spacing: 14) {
                            Image(systemName: "wifi.exclamationmark")
                                .font(.system(size: 38))
                                .foregroundStyle(.orange)
                            Text("无法连接到 Clotho 服务")
                                .font(.headline)
                            Text("\(url.absoluteString)\n\(err)")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .multilineTextAlignment(.center)
                                .padding(.horizontal, 24)
                            HStack(spacing: 12) {
                                Button("重试连接") {
                                    loadError = nil
                                    reloadToken = UUID()
                                }
                                .buttonStyle(.borderedProminent)
                                Button("切换服务器") {
                                    showServerSheet = true
                                }
                                .buttonStyle(.bordered)
                            }
                        }
                        .padding(24)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(Color(uiColor: .systemBackground).opacity(0.96))
                    }
                }
                .sheet(isPresented: $showServerSheet) {
                    ServerSetupView(isSheet: true) {
                        showServerSheet = false
                        loadError = nil
                        reloadToken = UUID()
                    }
                }
            } else {
                ServerSetupView(isSheet: false)
            }
        }
    }
}
