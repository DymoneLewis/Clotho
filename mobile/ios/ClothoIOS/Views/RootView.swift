import SwiftUI

struct RootView: View {
    @EnvironmentObject var serverStore: ServerStore
    @EnvironmentObject var notificationManager: NotificationManager
    @Environment(\.colorScheme) private var colorScheme

    @State private var showServerSheet: Bool = false
    @State private var loadError: String? = nil
    @State private var reloadToken: UUID = UUID()

    var body: some View {
        let theme = serverStore.activeTheme(for: colorScheme)

        Group {
            if let url = serverStore.activeURL {
                ZStack {
                    theme.canvasColor
                        .ignoresSafeArea()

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
                        VStack(spacing: 16) {
                            Image(systemName: "wifi.exclamationmark")
                                .font(.largeTitle)
                                .foregroundStyle(theme.textStrong)
                                .accessibilityHidden(true)

                            VStack(spacing: 6) {
                                Text("暂时连不上 Clotho 服务")
                                    .font(.title3.weight(.semibold))
                                    .foregroundStyle(theme.textStrong)
                                Text("把想法，织进每一天的日程。")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }

                            Text("\(url.absoluteString)\n\(err)")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                                .multilineTextAlignment(.center)
                                .padding(.horizontal, 20)

                            HStack(spacing: 12) {
                                Button {
                                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                                    loadError = nil
                                    reloadToken = UUID()
                                } label: {
                                    Text("重新连接")
                                        .font(.subheadline.weight(.semibold))
                                        .padding(.horizontal, 18)
                                        .padding(.vertical, 10)
                                        .background(theme.primaryFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                        .foregroundStyle(theme.primaryInk)
                                }
                                .accessibilityHint("重新尝试连接当前 Clotho 服务")

                                Button {
                                    showServerSheet = true
                                } label: {
                                    Text("切换服务器")
                                        .font(.subheadline.weight(.medium))
                                        .padding(.horizontal, 16)
                                        .padding(.vertical, 10)
                                        .background(theme.surfaceColor, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                        .overlay(
                                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                                .stroke(Color.primary.opacity(0.22), lineWidth: 1)
                                        )
                                        .foregroundStyle(theme.textStrong)
                                }
                                .accessibilityHint("打开服务器选择与本地提醒设置面板")
                            }
                            .padding(.top, 4)
                        }
                        .padding(28)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(theme.canvasColor.opacity(0.96))
                    }
                }
                .sheet(isPresented: $showServerSheet) {
                    ServerSetupView(isSheet: true) {
                        showServerSheet = false
                        loadError = nil
                        reloadToken = UUID()
                    }
                    .presentationDetents([.large])
                    .presentationDragIndicator(.visible)
                }
            } else {
                ServerSetupView(isSheet: false)
            }
        }
        .preferredColorScheme(serverStore.preferredColorScheme)
    }
}
