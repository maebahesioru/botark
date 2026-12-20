import Foundation
import UIKit

public enum DesktopBridgeError: LocalizedError {
    case noReachableHost([String])
    case invalidResponse(String)
    case unauthorized
    case serverError(String)

    public var errorDescription: String? {
        switch self {
        case .noReachableHost(let hosts):
            return String.localizedStringWithFormat(String(localized: "Could not reach the desktop (tried %@). Check that both devices share a network or Tailscale and that Mobile Sync is on."), hosts.joined(separator: ", "))
        case .invalidResponse(let msg):
            return String.localizedStringWithFormat(String(localized: "The desktop returned invalid data: %@"), msg)
        case .unauthorized:
            return String(localized: "This device is no longer authorized. Scan a new pairing code to reconnect.")
        case .serverError(let msg):
            return msg
        }
    }
}

public actor DesktopBridgeClient {
    /// Sync capabilities advertised to the desktop via the `caps` query param.
    /// `orca-platform-v1`: this build can decode platformId "orca" bots,
    /// accounts, and room members, so the desktop may include them in
    /// snapshots. Builds without the capability must never receive them
    /// (their closed PlatformId enum would fail snapshot decoding).
    /// `room-create-v1`: this build can create collaboration rooms on a desktop
    /// that echoes the same capability back in `/pair`, `/snapshot`, and WS snapshots.
    /// `decisions-v1`: this build renders unified Decision Inbox quick replies when
    /// the desktop echoes `decisions-v1`; older desktops omit it and get the legacy UI.
    static let syncCapabilities = "orca-platform-v1,room-create-v1,decisions-v1"
    public static let roomCreateCapability = "room-create-v1"
    public static let decisionsCapability = "decisions-v1"

    private let session: URLSession
    private var wsTask: URLSessionWebSocketTask?
    private var receiveTask: Task<Void, Never>?
    private var pingTask: Task<Void, Never>?

    public init() {
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 12
        cfg.timeoutIntervalForResource = 60
        cfg.waitsForConnectivity = false
        self.session = URLSession(configuration: cfg)
    }

    /// Probes all advertised LAN / Tailscale IP candidates in parallel and returns the fastest responsive host.
    public func probeBestHost(hosts: [String], port: Int) async -> String? {
        await withTaskGroup(of: String?.self) { group in
            for host in hosts {
                group.addTask { [session] in
                    guard let url = URL(string: "http://\(host):\(port)/api/mobile/v1/ping") else { return nil }
                    var req = URLRequest(url: url)
                    req.timeoutInterval = 3.0
                    do {
                        let (data, resp) = try await session.data(for: req)
                        guard let http = resp as? HTTPURLResponse, http.statusCode == 200 else { return nil }
                        if let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                           obj["ok"] as? Bool == true {
                            return host
                        }
                        return nil
                    } catch {
                        return nil
                    }
                }
            }
            for await result in group {
                if let winner = result {
                    group.cancelAll()
                    return winner
                }
            }
            return nil
        }
    }

    /// Performs single-use QR pairing handshake and returns PairedDesktopInfo + initial snapshot + optional decrypted Hermes credentials.
    public func pair(
        payload: PairingPayload
    ) async throws -> (PairedDesktopInfo, WorkspaceSnapshot, [DirectHermesCredential]) {
        guard let activeHost = await probeBestHost(hosts: payload.hosts, port: payload.port) else {
            throw DesktopBridgeError.noReachableHost(payload.hosts)
        }
        guard let url = URL(string: "http://\(activeHost):\(payload.port)/api/mobile/v1/pair?caps=\(Self.syncCapabilities)") else {
            throw DesktopBridgeError.invalidResponse("Bad pair URL")
        }

        let (deviceName, deviceModel) = await MainActor.run {
            (UIDevice.current.name, UIDevice.current.model)
        }

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: [
            "pairToken": payload.token,
            "deviceName": deviceName,
            "deviceModel": deviceModel
        ])

        let (data, resp) = try await session.data(for: req)
        guard let http = resp as? HTTPURLResponse else {
            throw DesktopBridgeError.invalidResponse("No HTTP status")
        }
        let decoded = try JSONDecoder().decode(PairApiResponse.self, from: data)
        guard http.statusCode == 200, decoded.ok,
              let deviceId = decoded.deviceId,
              let deviceToken = decoded.deviceToken else {
            throw DesktopBridgeError.serverError(decoded.message ?? String.localizedStringWithFormat(String(localized: "Pairing failed (HTTP %lld)"), http.statusCode))
        }

        var directCreds: [DirectHermesCredential] = []
        if let enc = decoded.directCredentialsEnc, !enc.isEmpty {
            if let plain = try? SyncCrypto.decryptAesGcmCombined(enc, keyBase64Url: payload.key),
               let parsed = try? JSONDecoder().decode([DirectHermesCredential].self, from: plain) {
                directCreds = parsed
            }
        }

        let info = PairedDesktopInfo(
            deviceId: deviceId,
            deviceToken: deviceToken,
            hostName: decoded.hostName ?? payload.name,
            activeHost: activeHost,
            candidateHosts: payload.hosts,
            port: payload.port,
            fingerprint: decoded.fp ?? payload.fp,
            pairedAtMs: Date().timeIntervalSince1970 * 1000,
            serverCapabilities: decoded.capabilities
        )
        return (info, decoded.snapshot ?? .empty, directCreds)
    }

    public func fetchSnapshot(desktop: PairedDesktopInfo) async throws -> WorkspaceSnapshot {
        try await fetchSnapshotState(desktop: desktop).snapshot
    }

    public func fetchSnapshotState(
        desktop: PairedDesktopInfo
    ) async throws -> (snapshot: WorkspaceSnapshot, capabilities: [String]) {
        guard let url = URL(string: "http://\(desktop.activeHost):\(desktop.port)/api/mobile/v1/snapshot?caps=\(Self.syncCapabilities)") else {
            throw DesktopBridgeError.invalidResponse("Invalid URL")
        }
        var req = URLRequest(url: url)
        req.setValue("Bearer \(desktop.deviceToken)", forHTTPHeaderField: "Authorization")
        let (data, resp) = try await session.data(for: req)
        guard let http = resp as? HTTPURLResponse else {
            throw DesktopBridgeError.invalidResponse("No HTTP status")
        }
        if http.statusCode == 401 { throw DesktopBridgeError.unauthorized }
        guard http.statusCode == 200 else {
            throw DesktopBridgeError.serverError(String.localizedStringWithFormat(String(localized: "Snapshot sync failed (HTTP %lld)"), http.statusCode))
        }
        struct Wrapper: Decodable { let ok: Bool; let snapshot: WorkspaceSnapshot; let capabilities: [String]? }
        let decoded = try JSONDecoder().decode(Wrapper.self, from: data)
        return (decoded.snapshot, decoded.capabilities ?? [])
    }

    public func sendMessage(
        desktop: PairedDesktopInfo,
        botId: String,
        text: String,
        clientMessageId: String,
        attachments: [MobileOutboundAttachment] = []
    ) async throws -> String? {
        let pathSegment = CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: "/?#%"))
        let encodedBot = botId.addingPercentEncoding(withAllowedCharacters: pathSegment) ?? botId
        guard let url = URL(string: "http://\(desktop.activeHost):\(desktop.port)/api/mobile/v1/bots/\(encodedBot)/send") else {
            throw DesktopBridgeError.invalidResponse("Invalid URL")
        }
        struct SendPayload: Encodable {
            let text: String
            let clientMessageId: String
            let attachments: [MobileOutboundAttachment]?
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(desktop.deviceToken)", forHTTPHeaderField: "Authorization")
        req.httpBody = try JSONEncoder().encode(
            SendPayload(
                text: text,
                clientMessageId: clientMessageId,
                attachments: attachments.isEmpty ? nil : attachments
            )
        )
        let (data, resp) = try await session.data(for: req)
        guard let http = resp as? HTTPURLResponse else { throw DesktopBridgeError.invalidResponse("No status") }
        if http.statusCode == 401 { throw DesktopBridgeError.unauthorized }
        struct SendResponse: Decodable { let messageId: String?; let message: String? }
        let payload = try? JSONDecoder().decode(SendResponse.self, from: data)
        guard http.statusCode == 200 else {
            throw DesktopBridgeError.serverError(payload?.message ?? String.localizedStringWithFormat(String(localized: "Sending failed (HTTP %lld)"), http.statusCode))
        }
        return payload?.messageId
    }

    public func stopGeneration(desktop: PairedDesktopInfo, botId: String) async {
        let encodedBot = botId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? botId
        guard let url = URL(string: "http://\(desktop.activeHost):\(desktop.port)/api/mobile/v1/bots/\(encodedBot)/stop") else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("Bearer \(desktop.deviceToken)", forHTTPHeaderField: "Authorization")
        _ = try? await session.data(for: req)
    }

    public func startNewSession(desktop: PairedDesktopInfo, botId: String) async {
        let encodedBot = botId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? botId
        guard let url = URL(string: "http://\(desktop.activeHost):\(desktop.port)/api/mobile/v1/bots/\(encodedBot)/new-session") else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("Bearer \(desktop.deviceToken)", forHTTPHeaderField: "Authorization")
        _ = try? await session.data(for: req)
    }

    public func sendRoomMessage(
        desktop: PairedDesktopInfo,
        roomId: String,
        text: String,
        clientMessageId: String
    ) async throws -> String? {
        let pathSegment = CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: "/?#%"))
        let encodedRoom = roomId.addingPercentEncoding(withAllowedCharacters: pathSegment) ?? roomId
        guard let url = URL(string: "http://\(desktop.activeHost):\(desktop.port)/api/mobile/v1/rooms/\(encodedRoom)/send") else {
            throw DesktopBridgeError.invalidResponse("Invalid URL")
        }
        struct SendPayload: Encodable {
            let text: String
            let clientMessageId: String
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(desktop.deviceToken)", forHTTPHeaderField: "Authorization")
        req.httpBody = try JSONEncoder().encode(SendPayload(text: text, clientMessageId: clientMessageId))
        let (data, resp) = try await session.data(for: req)
        guard let http = resp as? HTTPURLResponse else { throw DesktopBridgeError.invalidResponse("No status") }
        if http.statusCode == 401 { throw DesktopBridgeError.unauthorized }
        struct SendResponse: Decodable { let messageId: String?; let message: String? }
        let payload = try? JSONDecoder().decode(SendResponse.self, from: data)
        guard http.statusCode == 200 else {
            throw DesktopBridgeError.serverError(payload?.message ?? String.localizedStringWithFormat(String(localized: "Sending failed (HTTP %lld)"), http.statusCode))
        }
        return payload?.messageId
    }

    public func createRoom(
        desktop: PairedDesktopInfo,
        request requestBody: CreateRoomRequest
    ) async throws -> CreateRoomApiResponse {
        guard let url = URL(string: "http://\(desktop.activeHost):\(desktop.port)/api/mobile/v1/rooms") else {
            throw DesktopBridgeError.invalidResponse("Invalid URL")
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(desktop.deviceToken)", forHTTPHeaderField: "Authorization")
        req.httpBody = try JSONEncoder().encode(requestBody)
        let (data, resp) = try await session.data(for: req)
        guard let http = resp as? HTTPURLResponse else { throw DesktopBridgeError.invalidResponse("No status") }
        if http.statusCode == 401 { throw DesktopBridgeError.unauthorized }
        let payload = try? JSONDecoder().decode(CreateRoomApiResponse.self, from: data)
        guard (200..<300).contains(http.statusCode),
              let payload, payload.ok,
              let roomId = payload.roomId, !roomId.isEmpty else {
            throw DesktopBridgeError.serverError(
                payload?.message ?? String.localizedStringWithFormat(String(localized: "Creating room failed (HTTP %lld)"), http.statusCode)
            )
        }
        return payload
    }

    public func stopRoom(desktop: PairedDesktopInfo, roomId: String) async {
        let encodedRoom = roomId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? roomId
        guard let url = URL(string: "http://\(desktop.activeHost):\(desktop.port)/api/mobile/v1/rooms/\(encodedRoom)/stop") else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("Bearer \(desktop.deviceToken)", forHTTPHeaderField: "Authorization")
        _ = try? await session.data(for: req)
    }

    public func decideApproval(
        desktop: PairedDesktopInfo,
        accountId: String,
        platformId: PlatformId,
        approvalId: String,
        decision: String
    ) async throws {
        let a = accountId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? accountId
        let p = approvalId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? approvalId
        guard let url = URL(string: "http://\(desktop.activeHost):\(desktop.port)/api/mobile/v1/approvals/\(a)/\(p)") else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(desktop.deviceToken)", forHTTPHeaderField: "Authorization")
        req.httpBody = try JSONSerialization.data(withJSONObject: [
            "platformId": platformId.rawValue,
            "decision": decision
        ])
        let (_, resp) = try await session.data(for: req)
        if let http = resp as? HTTPURLResponse, http.statusCode == 401 {
            throw DesktopBridgeError.unauthorized
        }
    }

    public func decideDecision(
        desktop: PairedDesktopInfo,
        decisionId: String,
        optionId: String,
        clientRequestId: String
    ) async throws -> DecideDecisionApiResponse {
        let pathSegment = CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: "/?#%"))
        let encodedId = decisionId.addingPercentEncoding(withAllowedCharacters: pathSegment) ?? decisionId
        guard let url = URL(string: "http://\(desktop.activeHost):\(desktop.port)/api/mobile/v1/decisions/\(encodedId)/decide") else {
            throw DesktopBridgeError.invalidResponse("Invalid decision URL")
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(desktop.deviceToken)", forHTTPHeaderField: "Authorization")
        req.httpBody = try JSONEncoder().encode(
            DecideDecisionRequest(optionId: optionId, clientRequestId: clientRequestId)
        )
        let (data, resp) = try await session.data(for: req)
        guard let http = resp as? HTTPURLResponse else {
            throw DesktopBridgeError.invalidResponse("No HTTP status")
        }
        if http.statusCode == 401 { throw DesktopBridgeError.unauthorized }
        let payload = try? JSONDecoder().decode(DecideDecisionApiResponse.self, from: data)
        guard (200..<300).contains(http.statusCode), let payload, payload.ok else {
            throw DesktopBridgeError.serverError(
                payload?.message ?? String.localizedStringWithFormat(String(localized: "Decision failed (HTTP %lld)"), http.statusCode)
            )
        }
        return payload
    }

    /// Opens an authenticated live WebSocket stream to BotArk Desktop.
    public func connectWebSocket(
        desktop: PairedDesktopInfo,
        onEvent: @escaping @Sendable (MobileWsEnvelope) -> Void,
        onDisconnect: @escaping @Sendable (Error?) -> Void
    ) {
        disconnectWebSocket()
        guard let tokenParam = desktop.deviceToken.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed),
              let url = URL(string: "ws://\(desktop.activeHost):\(desktop.port)/api/mobile/v1/ws?token=\(tokenParam)&caps=\(Self.syncCapabilities)") else {
            onDisconnect(DesktopBridgeError.invalidResponse("Bad WS URL"))
            return
        }

        let task = session.webSocketTask(with: url)
        self.wsTask = task
        task.resume()

        self.receiveTask = Task {
            let decoder = JSONDecoder()
            while !Task.isCancelled {
                do {
                    let msg = try await task.receive()
                    let rawData: Data?
                    switch msg {
                    case .string(let s): rawData = Data(s.utf8)
                    case .data(let d): rawData = d
                    @unknown default: rawData = nil
                    }
                    if let rawData, let env = try? decoder.decode(MobileWsEnvelope.self, from: rawData) {
                        if env.type != "pong" {
                            onEvent(env)
                        }
                    }
                } catch {
                    if !Task.isCancelled {
                        onDisconnect(error)
                    }
                    break
                }
            }
        }

        self.pingTask = Task {
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 20_000_000_000)
                guard !Task.isCancelled else { break }
                try? await task.send(.string("{\"type\":\"ping\"}"))
            }
        }
    }

    public func disconnectWebSocket() {
        receiveTask?.cancel()
        receiveTask = nil
        pingTask?.cancel()
        pingTask = nil
        wsTask?.cancel(with: .normalClosure, reason: nil)
        wsTask = nil
    }
}
