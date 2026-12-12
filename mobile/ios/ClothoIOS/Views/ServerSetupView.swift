import SwiftUI

struct ServerSetupView: View {
    @EnvironmentObject var serverStore: ServerStore
    @EnvironmentObject var notificationManager: NotificationManager
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dismiss) private var dismiss
    @StateObject private var bonjour = BonjourDiscovery()

    let isSheet: Bool
    var onDone: (() -> Void)? = nil

    @State private var manualURL: String = ""
    @State private var manualName: String = ""
    @State private var isTesting: Bool = false
    @State private var errorMessage: String? = nil

    var body: some View {
        let theme = serverStore.activeTheme(for: colorScheme)

        NavigationStack {
            List {
                // Section 0: Cloud Server Quick Connect
                Section {
                    Button {
                        connectTo(url: ServerStore.defaultCloudURL, name: ServerStore.defaultCloudName)
                    } label: {
                        HStack(spacing: 12) {
                            Image(systemName: "icloud.fill")
                                .foregroundStyle(theme.textStrong)
                                .frame(width: 24)
                                .accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(ServerStore.defaultCloudName)
                                    .font(.headline)
                                    .foregroundStyle(.primary)
                                Text(ServerStore.defaultCloudURL)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            if serverStore.activeURLString == ServerStore.defaultCloudURL {
                                Label("已连接", systemImage: "checkmark.circle.fill")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.green)
                            } else {
                                Text("连接")
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(theme.textStrong)
                            }
                        }
                    }
                    .disabled(isTesting)
                    .accessibilityLabel("\(ServerStore.defaultCloudName)，\(serverStore.activeURLString == ServerStore.defaultCloudURL ? "当前已连接" : "点击连接")")
                } header: {
                    Text("云端服务器（推荐）")
                } footer: {
                    Text("Clotho — 把想法，织进每一天的日程。")
                }

                // Section 1: Auto-discovered LAN Mac servers via Bonjour
                Section {
                    if bonjour.discovered.isEmpty {
                        HStack(spacing: 10) {
                            ProgressView()
                                .accessibilityHidden(true)
                            Text("正在搜索同 Wi-Fi 下的 Mac Clotho 服务…")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                        .padding(.vertical, 4)
                    } else {
                        ForEach(bonjour.discovered) { item in
                            Button {
                                connectTo(url: item.urlString, name: "\(item.name)（局域网）")
                            } label: {
                                HStack(spacing: 12) {
                                    Image(systemName: "laptopcomputer")
                                        .foregroundStyle(theme.textStrong)
                                        .frame(width: 24)
                                        .accessibilityHidden(true)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(item.name)
                                            .font(.headline)
                                            .foregroundStyle(.primary)
                                        Text(item.urlString)
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    Text("连接")
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(theme.textStrong)
                                }
                            }
                            .disabled(isTesting)
                            .accessibilityLabel("局域网服务 \(item.name)，点击连接")
                        }
                    }
                } header: {
                    HStack {
                        Text("局域网自动发现（Bonjour）")
                        Spacer()
                        Button("重新扫描") {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            bonjour.startSearching()
                        }
                        .font(.caption.weight(.medium))
                    }
                } footer: {
                    Text("确保 Mac 已打开 Clotho.app 或运行 ./start.sh，且 iPhone 与 Mac 连在同一个 Wi-Fi。")
                }

                // Section 2: Manual URL (LAN IP or Cloud Domain)
                Section("手动输入服务地址（云端域名或局域网）") {
                    TextField("例如：https://clotho-server.top", text: $manualURL)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled(true)
                        .accessibilityLabel("服务地址")

                    TextField("备注名称（可选，如：家里 Mac / 云服务器）", text: $manualName)
                        .accessibilityLabel("服务器备注名称")

                    if let err = errorMessage {
                        Text(err)
                            .font(.footnote)
                            .foregroundStyle(.red)
                    }

                    Button {
                        connectTo(url: manualURL, name: manualName)
                    } label: {
                        HStack {
                            Spacer()
                            if isTesting {
                                ProgressView()
                                    .tint(theme.primaryInk)
                                    .padding(.trailing, 6)
                                Text("正在测试连接…")
                                    .font(.subheadline.weight(.semibold))
                            } else {
                                Text("测试并连接")
                                    .font(.subheadline.weight(.semibold))
                            }
                            Spacer()
                        }
                        .padding(.vertical, 6)
                        .background(theme.primaryFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .foregroundStyle(theme.primaryInk)
                    }
                    .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
                    .disabled(isTesting || manualURL.trimmingCharacters(in: .whitespaces).isEmpty)
                    .opacity(isTesting || manualURL.trimmingCharacters(in: .whitespaces).isEmpty ? 0.45 : 1.0)
                }

                // Section 3: Saved Servers
                if !serverStore.savedServers.isEmpty {
                    Section("历史服务器（点击快速切换）") {
                        ForEach(serverStore.savedServers) { srv in
                            Button {
                                connectTo(url: srv.url, name: srv.name)
                            } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(srv.name)
                                            .font(.subheadline.weight(.medium))
                                            .foregroundStyle(.primary)
                                        Text(srv.url)
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    if serverStore.activeURLString == srv.url {
                                        Image(systemName: "checkmark.circle.fill")
                                            .foregroundStyle(.green)
                                            .accessibilityLabel("当前使用中")
                                    }
                                }
                            }
                            .disabled(isTesting)
                        }
                        .onDelete { offsets in
                            for idx in offsets {
                                serverStore.removeServer(serverStore.savedServers[idx])
                            }
                        }
                    }
                }

                // Section 4: Native iOS Local Notifications Status
                Section("iPhone 原生系统日程提醒") {
                    HStack {
                        Text("本地提醒同步状态")
                        Spacer()
                        Text(notificationManager.lastSyncText)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    Button {
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        notificationManager.syncFromBackend(store: serverStore)
                    } label: {
                        Label("立即同步未来 7 天日程提醒到 iPhone", systemImage: "bell.badge")
                            .foregroundStyle(theme.textStrong)
                    }
                    .disabled(serverStore.activeURLString.isEmpty || serverStore.authToken.isEmpty)
                }
            }
            .navigationTitle(isSheet ? "服务器与原生提醒" : "连接 Clotho")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if isSheet {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("完成") {
                            if let onDone = onDone {
                                onDone()
                            } else {
                                dismiss()
                            }
                        }
                        .fontWeight(.semibold)
                    }
                }
            }
            .onAppear {
                if manualURL.isEmpty && !serverStore.activeURLString.isEmpty {
                    manualURL = serverStore.activeURLString
                }
                bonjour.startSearching()
                notificationManager.refreshAuthorizationStatus()
            }
            .onDisappear {
                bonjour.stopSearching()
            }
        }
        .preferredColorScheme(serverStore.preferredColorScheme)
    }

    private func connectTo(url: String, name: String) {
        errorMessage = nil
        isTesting = true
        Task {
            let res = await serverStore.verifyAndSelect(rawURL: url, friendlyName: name)
            isTesting = false
            switch res {
            case .success:
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                notificationManager.syncFromBackend(store: serverStore)
                if let onDone = onDone {
                    onDone()
                } else {
                    dismiss()
                }
            case .failure(let err):
                UINotificationFeedbackGenerator().notificationOccurred(.error)
                errorMessage = err.localizedDescription
            }
        }
    }
}
