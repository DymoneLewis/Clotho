import Foundation
import Network

struct DiscoveredClothoServer: Identifiable, Equatable {
    let id: String
    let name: String
    let host: String
    let port: Int

    var urlString: String {
        "http://\(host):\(port)"
    }
}

@MainActor
final class BonjourDiscovery: NSObject, ObservableObject {
    @Published var discovered: [DiscoveredClothoServer] = []
    @Published var isSearching: Bool = false

    private var netServiceBrowser: NetServiceBrowser?
    private var resolvingServices: [NetService] = []

    func startSearching() {
        stopSearching()
        discovered = []
        isSearching = true

        let browser = NetServiceBrowser()
        browser.delegate = self
        browser.searchForServices(ofType: "_clotho._tcp.", inDomain: "local.")
        netServiceBrowser = browser
    }

    func stopSearching() {
        netServiceBrowser?.stop()
        netServiceBrowser = nil
        resolvingServices.forEach { $0.stop() }
        resolvingServices.removeAll()
        isSearching = false
    }
}

extension BonjourDiscovery: NetServiceBrowserDelegate, NetServiceDelegate {
    nonisolated func netServiceBrowser(_ browser: NetServiceBrowser, didFind service: NetService, moreComing: Bool) {
        Task { @MainActor in
            service.delegate = self
            resolvingServices.append(service)
            service.resolve(withTimeout: 5.0)
        }
    }

    nonisolated func netServiceBrowser(_ browser: NetServiceBrowser, didRemove service: NetService, moreComing: Bool) {
        Task { @MainActor in
            discovered.removeAll { $0.name == service.name }
        }
    }

    nonisolated func netServiceDidResolveAddress(_ sender: NetService) {
        let resolvedName = sender.name
        let port = sender.port
        var ipAddress: String? = nil

        if let addresses = sender.addresses {
            for addrData in addresses {
                addrData.withUnsafeBytes { rawBuf in
                    guard let base = rawBuf.baseAddress else { return }
                    let sockaddrPtr = base.assumingMemoryBound(to: sockaddr.self)
                    if sockaddrPtr.pointee.sa_family == UInt8(AF_INET) {
                        var hostname = [CChar](repeating: 0, count: Int(NI_MAXHOST))
                        if getnameinfo(
                            sockaddrPtr,
                            socklen_t(addrData.count),
                            &hostname,
                            socklen_t(hostname.count),
                            nil,
                            0,
                            NI_NUMERICHOST
                        ) == 0 {
                            ipAddress = String(cString: hostname)
                        }
                    }
                }
                if ipAddress != nil { break }
            }
        }

        let finalHost = ipAddress ?? sender.hostName?.trimmingCharacters(in: CharacterSet(charactersIn: "."))
        guard let host = finalHost, !host.isEmpty, port > 0 else { return }

        Task { @MainActor in
            let item = DiscoveredClothoServer(
                id: "\(host):\(port)",
                name: resolvedName,
                host: host,
                port: port
            )
            if !discovered.contains(item) {
                discovered.append(item)
            }
        }
    }
}
