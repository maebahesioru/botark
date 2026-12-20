import Foundation

public enum PlatformId: String, Codable, CaseIterable, Identifiable, Sendable {
    case metaMuse = "meta-muse"
    case grok = "grok"
    case dot = "dot"
    case hark = "hark"
    case hermes = "hermes"
    case antigravity = "antigravity"
    case cue = "cue"
    case orca = "orca"

    public var id: String { rawValue }

    public var displayName: String {
        switch self {
        case .metaMuse: return "Meta Muse"
        case .grok: return "Grok Bot"
        case .dot: return "ChatGPT Dot"
        case .hark: return "Hark"
        case .hermes: return "Hermes"
        case .antigravity: return "Antigravity"
        case .cue: return "Cue (Manus)"
        case .orca: return "Orca"
        }
    }

    public var shortLabel: String {
        switch self {
        case .metaMuse: return "Muse"
        case .grok: return "Grok"
        case .dot: return "Dot"
        case .hark: return "Hark"
        case .hermes: return "Hermes"
        case .antigravity: return "Antigravity"
        case .cue: return "Cue"
        case .orca: return "Orca"
        }
    }

    public var assetImageName: String {
        switch self {
        case .metaMuse: return "PlatformMuse"
        case .grok: return "PlatformGrok"
        case .dot: return "PlatformDot"
        case .hark: return "PlatformHark"
        case .hermes: return "PlatformHermes"
        case .antigravity: return "PlatformAntigravity"
        case .cue: return "PlatformCue"
        case .orca: return "PlatformOrca"
        }
    }

    public var supportsQuickNewSession: Bool {
        self == .metaMuse || self == .grok || self == .hermes || self == .antigravity
    }

    public var supportsCollabRooms: Bool {
        self != .orca
    }

    public var defaultHomeUrl: String {
        switch self {
        case .antigravity: return "https://antigravity.google.com"
        case .metaMuse: return "https://muse.ai"
        case .grok: return "https://grok.com"
        case .dot: return "https://chatgpt.com/dots"
        case .hark: return "https://app.hark.com"
        case .cue: return "https://cue.im"
        case .orca: return "https://orca.dev/docs/bots"
        case .hermes: return ""
        }
    }

    public var standaloneSubtitle: String {
        switch self {
        case .antigravity: return String(localized: "Google Cloud Agent")
        case .metaMuse: return String(localized: "Meta Personal Agent")
        case .grok: return "xAI Grok"
        case .dot: return "OpenAI Dot"
        case .hark: return String(localized: "Hark Personal Assistant")
        case .cue: return String(localized: "Manus Cue Personal Agent")
        case .hermes: return String(localized: "Open-Source SSE Gateway")
        case .orca: return "Orca Desktop Agent"
        }
    }

    public var standaloneTag: String {
        self == .hermes ? String(localized: "Direct Connection") : String(localized: "Standalone Sign-In")
    }

    /// Standalone add-bot picker order. Orca is intentionally excluded: it is
    /// configured on the desktop (via the `orca` CLI) and only synced to the
    /// phone, so it must not be offered for on-device account creation.
    public static let pickerOrder: [PlatformId] = [
        .antigravity, .metaMuse, .grok, .dot, .hark, .cue, .hermes
    ]
}

public enum ConnectionStatus: String, Codable, Sendable {
    case online
    case busy
    case attention
    case offline
    case error

    public var isLive: Bool {
        self == .online || self == .busy || self == .attention
    }

    public var label: String {
        switch self {
        case .online: return String(localized: "Online")
        case .busy: return String(localized: "Running")
        case .attention: return String(localized: "Needs Approval")
        case .offline: return String(localized: "Offline")
        case .error: return String(localized: "Error")
        }
    }
}

public struct SyncedGroup: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let collapsed: Bool

    public init(id: String, name: String, collapsed: Bool = false) {
        self.id = id
        self.name = name
        self.collapsed = collapsed
    }

    static let standaloneDefault = SyncedGroup(id: "grp_standalone", name: "Personal Agents")

    func displayName(in bundle: Bundle = .main) -> String {
        // Older snapshots stored the default in the language active at creation.
        // User-named groups, including names received from a desktop, are data.
        guard id == Self.standaloneDefault.id,
              name == Self.standaloneDefault.name || name == "个人智能体" else { return name }
        return bundle.localizedString(forKey: Self.standaloneDefault.name, value: nil, table: nil)
    }
}

public struct SyncedAccount: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let platformId: PlatformId
    public var displayName: String
    public var handle: String
    public var status: ConnectionStatus
    public var statusDetail: String?

    public init(
        id: String,
        platformId: PlatformId,
        displayName: String,
        handle: String,
        status: ConnectionStatus,
        statusDetail: String? = nil
    ) {
        self.id = id
        self.platformId = platformId
        self.displayName = displayName
        self.handle = handle
        self.status = status
        self.statusDetail = statusDetail
    }
}

public struct SyncedBot: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let platformId: PlatformId
    public var name: String
    public var avatar: String?
    public var avatarShape: String?
    public var avatarColor: String?
    public var emoji: String?
    public var groupId: String
    public var pinned: Bool?
    public var activeAccountId: String
    public var activeSessionId: String?
    public var standaloneUrl: String?
    public var lastActivityAt: Double

    public var isStandaloneWeb: Bool {
        guard let url = standaloneUrl?.trimmingCharacters(in: .whitespacesAndNewlines) else { return false }
        return !url.isEmpty
    }

    public init(
        id: String,
        platformId: PlatformId,
        name: String,
        avatar: String? = nil,
        avatarShape: String? = nil,
        avatarColor: String? = nil,
        emoji: String? = nil,
        groupId: String,
        pinned: Bool? = nil,
        activeAccountId: String,
        activeSessionId: String? = nil,
        standaloneUrl: String? = nil,
        lastActivityAt: Double = Date().timeIntervalSince1970 * 1000
    ) {
        self.id = id
        self.platformId = platformId
        self.name = name
        self.avatar = avatar
        self.avatarShape = avatarShape
        self.avatarColor = avatarColor
        self.emoji = emoji
        self.groupId = groupId
        self.pinned = pinned
        self.activeAccountId = activeAccountId
        self.activeSessionId = activeSessionId
        self.standaloneUrl = standaloneUrl
        self.lastActivityAt = lastActivityAt
    }
}

public struct SyncedToolCall: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public var toolType: String?
    public var status: String
    public var summary: String?

    public init(id: String, name: String, toolType: String? = nil, status: String, summary: String? = nil) {
        self.id = id
        self.name = name
        self.toolType = toolType
        self.status = status
        self.summary = summary
    }
}

public struct SyncedMediaPart: Codable, Equatable, Sendable {
    public let kind: String
    public let path: String
    public var name: String?
    public var mimeType: String?

    public init(kind: String, path: String, name: String? = nil, mimeType: String? = nil) {
        self.kind = kind
        self.path = path
        self.name = name
        self.mimeType = mimeType
    }
}

public struct MobileOutboundAttachment: Codable, Equatable, Sendable {
    public let name: String
    public let mimeType: String
    public let dataUrl: String
    public var size: Int?

    public init(name: String, mimeType: String, dataUrl: String, size: Int? = nil) {
        self.name = name
        self.mimeType = mimeType
        self.dataUrl = dataUrl
        self.size = size
    }
}

public struct SyncedMessage: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let botId: String
    public let accountId: String
    public let role: String // "user" | "bot"
    public var text: String
    public var createdAt: Double
    public var delivery: String?
    public var error: String?
    public var tools: [SyncedToolCall]?
    public var media: [SyncedMediaPart]?
    var isLocalRelayMessage = false

    private enum CodingKeys: String, CodingKey {
        case id, botId, accountId, role, text, createdAt, delivery, error, tools, media
    }

    public var isUser: Bool { role == "user" }

    public init(
        id: String,
        botId: String,
        accountId: String,
        role: String,
        text: String,
        createdAt: Double,
        delivery: String? = nil,
        error: String? = nil,
        tools: [SyncedToolCall]? = nil,
        media: [SyncedMediaPart]? = nil
    ) {
        self.id = id
        self.botId = botId
        self.accountId = accountId
        self.role = role
        self.text = text
        self.createdAt = createdAt
        self.delivery = delivery
        self.error = error
        self.tools = tools
        self.media = media
    }
}

public struct SyncedApprovalOptionDetail: Codable, Equatable, Sendable {
    public let kind: String
    public let label: String?
    public let labelKind: String?
    public let scope: String?
    public let opensUrl: String?

    public init(kind: String, label: String? = nil, labelKind: String? = nil, scope: String? = nil, opensUrl: String? = nil) {
        self.kind = kind
        self.label = label
        self.labelKind = labelKind
        self.scope = scope
        self.opensUrl = opensUrl
    }
}

public struct SyncedApproval: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public var status: String
    public var title: String
    public var detail: String?
    public var approvalType: String?
    public var host: String?
    public var decisionOptions: [String]?
    public var reason: String?
    /// decisions-v1 enriched metadata (omitted by older desktops and for legacy clients).
    public var hasExplicitTitle: Bool?
    public var decisionOptionDetails: [SyncedApprovalOptionDetail]?
    public var createdAt: Double?
    public var expiresAt: Double?

    public init(
        id: String,
        status: String = "pending",
        title: String,
        detail: String? = nil,
        approvalType: String? = nil,
        host: String? = nil,
        decisionOptions: [String]? = nil,
        reason: String? = nil,
        hasExplicitTitle: Bool? = nil,
        decisionOptionDetails: [SyncedApprovalOptionDetail]? = nil,
        createdAt: Double? = nil,
        expiresAt: Double? = nil
    ) {
        self.id = id
        self.status = status
        self.title = title
        self.detail = detail
        self.approvalType = approvalType
        self.host = host
        self.decisionOptions = decisionOptions
        self.reason = reason
        self.hasExplicitTitle = hasExplicitTitle
        self.decisionOptionDetails = decisionOptionDetails
        self.createdAt = createdAt
        self.expiresAt = expiresAt
    }
}

public struct SyncedDecisionOption: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let label: String
    public let style: String?
    public let decision: String?
    public let scope: String?
    public let opensUrl: String?
    public let labelVariant: String?
    public let serviceName: String?

    public init(
        id: String,
        label: String,
        style: String? = nil,
        decision: String? = nil,
        scope: String? = nil,
        opensUrl: String? = nil,
        labelVariant: String? = nil,
        serviceName: String? = nil
    ) {
        self.id = id
        self.label = label
        self.style = style
        self.decision = decision
        self.scope = scope
        self.opensUrl = opensUrl
        self.labelVariant = labelVariant
        self.serviceName = serviceName
    }

    /// Localizes known canonical kinds while preserving server-supplied custom labels verbatim.
    public var displayLabel: String {
        let kind = decision ?? id
        switch kind {
        case "allow_once", "approve":
            if label != "Allow once" { return label }
            return String(localized: "Allow once")
        case "allow_session":
            if label != "Allow for this task" { return label }
            return String(localized: "Allow for this task")
        case "allow_always":
            if labelVariant == "uploads" || label == "Always allow uploads to this site" {
                return String(localized: "Always allow uploads to this site")
            }
            if labelVariant == "site" || (scope == "destination_domain" && label == "Always allow this site") {
                return String(localized: "Always allow this site")
            }
            if labelVariant == "item" || (scope == "entity" && label == "Always allow for this item") {
                return String(localized: "Always allow for this item")
            }
            if labelVariant == "connector_service", let serviceName, !serviceName.isEmpty {
                return String.localizedStringWithFormat(String(localized: "Always allow all %@ actions"), serviceName)
            }
            if labelVariant == "connector_all" || (scope == "connector_all_actions" && label == "Always allow all connector actions") {
                return String(localized: "Always allow all connector actions")
            }
            if labelVariant == "always" {
                return String(localized: "Always allow")
            }
            if label != "Always allow" { return label }
            return String(localized: "Always allow")
        case "deny", "reject":
            if label != "Deny" { return label }
            return String(localized: "Deny")
        case "deny_always":
            if label != "Always deny" { return label }
            return String(localized: "Always deny")
        case "confirm":
            if label != "Confirm" { return label }
            return String(localized: "Confirm")
        case "cancel":
            if label != "Cancel" { return label }
            return String(localized: "Cancel")
        default:
            return label
        }
    }
}

public struct SyncedDecision: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let source: String
    public let botId: String?
    public let roomId: String?
    public let accountId: String
    /// Raw platform wire ID kept as String so internal/future sources never fail snapshot decoding.
    public let platformId: String
    public let approvalId: String?
    public let title: String
    public let detail: String?
    public let createdAt: Double
    public let expiresAt: Double?
    public let status: String
    public let resolvedOptionId: String?
    public let options: [SyncedDecisionOption]

    public var platform: PlatformId? { PlatformId(rawValue: platformId) }

    public init(
        id: String,
        source: String,
        botId: String? = nil,
        roomId: String? = nil,
        accountId: String,
        platformId: String,
        approvalId: String? = nil,
        title: String,
        detail: String? = nil,
        createdAt: Double,
        expiresAt: Double? = nil,
        status: String = "pending",
        resolvedOptionId: String? = nil,
        options: [SyncedDecisionOption]
    ) {
        self.id = id
        self.source = source
        self.botId = botId
        self.roomId = roomId
        self.accountId = accountId
        self.platformId = platformId
        self.approvalId = approvalId
        self.title = title
        self.detail = detail
        self.createdAt = createdAt
        self.expiresAt = expiresAt
        self.status = status
        self.resolvedOptionId = resolvedOptionId
        self.options = options
    }

    public func isPending(nowMs: Double = Date().timeIntervalSince1970 * 1000) -> Bool {
        guard status == "pending" else { return false }
        if let expiresAt, expiresAt > 0, expiresAt <= nowMs { return false }
        return true
    }

    public var sourceBadge: String {
        switch source {
        case "hermes": return "Hermes"
        case "muse-sentinel": return "Muse Sentinel"
        default: return "BotArk"
        }
    }
}

public struct SyncedRoomMember: Codable, Identifiable, Equatable, Sendable {
    public let botId: String
    public let name: String
    /// Raw platform wire ID kept as String so unknown platforms never break snapshot decoding.
    public let platformId: String?
    public let role: String
    public let state: String
    public let detail: String?

    public var id: String { botId }
    public var platform: PlatformId? { platformId.flatMap(PlatformId.init(rawValue:)) }
    public var isCoordinator: Bool { role == "coordinator" }

    public init(
        botId: String,
        name: String,
        platformId: String? = nil,
        role: String = "member",
        state: String = "idle",
        detail: String? = nil
    ) {
        self.botId = botId
        self.name = name
        self.platformId = platformId
        self.role = role
        self.state = state
        self.detail = detail
    }
}

public struct SyncedRoomMessage: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let author: String
    public let authorBotId: String?
    public var text: String
    public let createdAt: Double?
    public let notice: Bool?
    public let final: Bool?
    public let handoffBotIds: [String]?
    public let media: [SyncedMediaPart]?
    public var delivery: String?
    public var error: String?
    var isLocalRelayMessage = false

    private enum CodingKeys: String, CodingKey {
        case id, author, authorBotId, text, createdAt, notice, final, handoffBotIds, media, delivery, error
    }

    public var isUser: Bool {
        authorBotId == nil && (author == "User" || author.hasPrefix("Slack "))
    }

    public init(
        id: String,
        author: String,
        authorBotId: String? = nil,
        text: String,
        createdAt: Double? = nil,
        notice: Bool? = nil,
        final: Bool? = nil,
        handoffBotIds: [String]? = nil,
        media: [SyncedMediaPart]? = nil,
        delivery: String? = nil,
        error: String? = nil
    ) {
        self.id = id
        self.author = author
        self.authorBotId = authorBotId
        self.text = text
        self.createdAt = createdAt
        self.notice = notice
        self.final = final
        self.handoffBotIds = handoffBotIds
        self.media = media
        self.delivery = delivery
        self.error = error
    }
}

public struct SyncedRoomTask: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let assigneeBotId: String
    public let assigneeName: String
    public let prompt: String
    public let assignedBy: String
    public let state: String
    public let updatedAt: Double?

    public init(
        id: String,
        assigneeBotId: String,
        assigneeName: String,
        prompt: String,
        assignedBy: String,
        state: String,
        updatedAt: Double? = nil
    ) {
        self.id = id
        self.assigneeBotId = assigneeBotId
        self.assigneeName = assigneeName
        self.prompt = prompt
        self.assignedBy = assignedBy
        self.state = state
        self.updatedAt = updatedAt
    }
}

public struct SyncedRoomTaskCounts: Codable, Equatable, Sendable {
    public let open: Int
    public let working: Int
    public let done: Int
    public let failed: Int
    public let total: Int

    public init(open: Int = 0, working: Int = 0, done: Int = 0, failed: Int = 0, total: Int = 0) {
        self.open = open
        self.working = working
        self.done = done
        self.failed = failed
        self.total = total
    }
}

public struct SyncedRoom: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let pinned: Bool?
    public let mode: String
    public let coordinatorId: String?
    public let goal: String
    public let isFinal: Bool
    public let running: Bool
    public let speaker: String?
    public let turn: Int?
    public let turnLimit: Int
    public let error: String?
    public let taskCounts: SyncedRoomTaskCounts
    public let members: [SyncedRoomMember]
    public let tasks: [SyncedRoomTask]
    public var messages: [SyncedRoomMessage]
    public let liveReply: SyncedRoomMessage?
    public let updatedAtMs: Double

    public init(
        id: String,
        title: String,
        pinned: Bool? = nil,
        mode: String = "auto",
        coordinatorId: String? = nil,
        goal: String = "",
        isFinal: Bool = false,
        running: Bool = false,
        speaker: String? = nil,
        turn: Int? = nil,
        turnLimit: Int = 6,
        error: String? = nil,
        taskCounts: SyncedRoomTaskCounts = SyncedRoomTaskCounts(),
        members: [SyncedRoomMember] = [],
        tasks: [SyncedRoomTask] = [],
        messages: [SyncedRoomMessage] = [],
        liveReply: SyncedRoomMessage? = nil,
        updatedAtMs: Double = 0
    ) {
        self.id = id
        self.title = title
        self.pinned = pinned
        self.mode = mode
        self.coordinatorId = coordinatorId
        self.goal = goal
        self.isFinal = isFinal
        self.running = running
        self.speaker = speaker
        self.turn = turn
        self.turnLimit = turnLimit
        self.error = error
        self.taskCounts = taskCounts
        self.members = members
        self.tasks = tasks
        self.messages = messages
        self.liveReply = liveReply
        self.updatedAtMs = updatedAtMs
    }

    public var displayText: String {
        goal.isEmpty ? title : goal
    }
}

public struct WorkspaceSnapshot: Codable, Equatable, Sendable {
    public var version: Int
    public var updatedAtMs: Double
    public var hostName: String
    public var selectedBotId: String?
    public var groups: [SyncedGroup]
    public var bots: [SyncedBot]
    public var accounts: [String: SyncedAccount]
    public var messages: [String: [SyncedMessage]]
    public var approvals: [String: [SyncedApproval]]
    public var rooms: [SyncedRoom]?
    public var decisions: [SyncedDecision]?

    public static let empty = WorkspaceSnapshot(
        version: 1,
        updatedAtMs: 0,
        hostName: "",
        selectedBotId: nil,
        groups: [],
        bots: [],
        accounts: [:],
        messages: [:],
        approvals: [:],
        rooms: [],
        decisions: nil
    )

    public var collaborationRooms: [SyncedRoom] { rooms ?? [] }

    mutating func carryLocalRelayMessages(from current: WorkspaceSnapshot) {
        for bot in bots {
            guard let previous = current.bots.first(where: { $0.id == bot.id }),
                  previous.activeAccountId == bot.activeAccountId,
                  previous.activeSessionId == bot.activeSessionId else { continue }
            let receivedIds = Set(messages[bot.id, default: []].map(\.id))
            let pending = current.messages[bot.id, default: []].filter {
                $0.isLocalRelayMessage && !receivedIds.contains($0.id)
            }
            if !pending.isEmpty { messages[bot.id, default: []].append(contentsOf: pending) }
        }
        guard let currentRooms = current.rooms, var nextRooms = rooms else { return }
        let currentById = Dictionary(uniqueKeysWithValues: currentRooms.map { ($0.id, $0) })
        for idx in nextRooms.indices {
            guard let previous = currentById[nextRooms[idx].id] else { continue }
            let receivedIds = Set(nextRooms[idx].messages.map(\.id))
            let pending = previous.messages.filter { $0.isLocalRelayMessage && !receivedIds.contains($0.id) }
            if !pending.isEmpty { nextRooms[idx].messages.append(contentsOf: pending) }
        }
        rooms = nextRooms
    }

    var withoutLocalRelayMessages: WorkspaceSnapshot {
        var result = self
        result.messages = messages.mapValues { $0.filter { !$0.isLocalRelayMessage } }
        result.rooms = rooms?.map { room in
            var copy = room
            copy.messages = room.messages.filter { !$0.isLocalRelayMessage }
            return copy
        }
        return result
    }
}

public struct DirectHermesCredential: Codable, Identifiable, Equatable, Sendable {
    public var id: String { accountId }
    public let accountId: String
    public var botId: String?
    public var botName: String?
    public var baseUrl: String
    public var apiKey: String?
    public var model: String?
    public var displayName: String?

    public init(
        accountId: String,
        botId: String? = nil,
        botName: String? = nil,
        baseUrl: String,
        apiKey: String? = nil,
        model: String? = nil,
        displayName: String? = nil
    ) {
        self.accountId = accountId
        self.botId = botId
        self.botName = botName
        self.baseUrl = baseUrl
        self.apiKey = apiKey
        self.model = model
        self.displayName = displayName
    }
}

public enum RoomReplyMode: String, Codable, CaseIterable, Identifiable, Sendable {
    case auto
    case manual

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .auto: return String(localized: "Auto Handoff")
        case .manual: return String(localized: "Manual @")
        }
    }
}

public struct CreateRoomRequest: Encodable, Equatable, Sendable {
    public static let minMembers = 2
    public static let maxMembers = 6
    public static let minTurnLimit = 1
    public static let maxTurnLimit = 24
    public static let defaultTurnLimit = 8
    public static let titleMaxChars = 120
    public static let goalMaxChars = 8_000

    public let title: String?
    public let goal: String?
    public let memberIds: [String]
    public let mode: String
    public let turnLimit: Int
    public let clientRequestId: String

    public init(
        title: String? = nil,
        goal: String? = nil,
        memberIds: [String],
        mode: RoomReplyMode = .auto,
        turnLimit: Int = CreateRoomRequest.defaultTurnLimit,
        clientRequestId: String
    ) {
        let trimmedTitle = title?.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedGoal = goal?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.title = trimmedTitle?.isEmpty == false ? trimmedTitle : nil
        self.goal = trimmedGoal?.isEmpty == false ? trimmedGoal : nil
        self.memberIds = memberIds
        self.mode = mode.rawValue
        self.turnLimit = turnLimit
        self.clientRequestId = clientRequestId
    }
}

public struct RoomCreateRequestTracker: Sendable {
    private struct FormSignature: Hashable, Sendable {
        let title: String
        let goal: String
        let memberIds: [String]
        let mode: RoomReplyMode
        let turnLimit: Int
    }

    private var idsBySignature: [FormSignature: String] = [:]

    public init() {}

    public static func makeClientRequestId() -> String {
        "ios_roomcreate_\(UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased())"
    }

    public mutating func clientRequestId(
        title: String,
        goal: String,
        memberIds: [String],
        mode: RoomReplyMode,
        turnLimit: Int
    ) -> String {
        let signature = FormSignature(
            title: title.trimmingCharacters(in: .whitespacesAndNewlines),
            goal: goal.trimmingCharacters(in: .whitespacesAndNewlines),
            memberIds: memberIds,
            mode: mode,
            turnLimit: turnLimit
        )
        if let existing = idsBySignature[signature] {
            return existing
        }
        let nextId = Self.makeClientRequestId()
        idsBySignature[signature] = nextId
        return nextId
    }
}

public struct CreateRoomApiResponse: Decodable, Sendable {
    public let ok: Bool
    public let roomId: String?
    public let room: SyncedRoom?
    public let code: String?
    public let message: String?
}

public struct DecideDecisionRequest: Encodable, Equatable, Sendable {
    public let optionId: String
    public let clientRequestId: String

    public init(optionId: String, clientRequestId: String) {
        self.optionId = optionId
        self.clientRequestId = clientRequestId
    }
}

public struct DecideDecisionApiResponse: Decodable, Equatable, Sendable {
    public let ok: Bool
    public let decisionId: String?
    public let optionId: String?
    public let status: String?
    public let alreadyResolved: Bool?
    public let code: String?
    public let message: String?
}

/// Reuses one idempotency key across retries of the same `[decisionId, optionId]` tap.
public struct DecisionRequestTracker: Sendable {
    private var idsByTarget: [String: String] = [:]

    public init() {}

    public static func makeClientRequestId() -> String {
        "ios_decide_\(UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased())"
    }

    public mutating func clientRequestId(decisionId: String, optionId: String) -> String {
        let key = "\(decisionId)\u{1F}\(optionId)"
        if let existing = idsByTarget[key] { return existing }
        let next = Self.makeClientRequestId()
        idsByTarget[key] = next
        return next
    }

    public mutating func clear(decisionId: String) {
        idsByTarget = idsByTarget.filter { !$0.key.hasPrefix("\(decisionId)\u{1F}") }
    }
}

public struct PairedDesktopInfo: Codable, Equatable, Sendable {
    public var deviceId: String
    public var deviceToken: String
    public var hostName: String
    public var activeHost: String
    public var candidateHosts: [String]
    public var port: Int
    public var fingerprint: String
    public var pairedAtMs: Double
    public var serverCapabilities: [String]?

    public init(
        deviceId: String,
        deviceToken: String,
        hostName: String,
        activeHost: String,
        candidateHosts: [String],
        port: Int,
        fingerprint: String,
        pairedAtMs: Double,
        serverCapabilities: [String]? = nil
    ) {
        self.deviceId = deviceId
        self.deviceToken = deviceToken
        self.hostName = hostName
        self.activeHost = activeHost
        self.candidateHosts = candidateHosts
        self.port = port
        self.fingerprint = fingerprint
        self.pairedAtMs = pairedAtMs
        self.serverCapabilities = serverCapabilities
    }
}

public struct PairingPayload: Equatable, Sendable {
    public let version: Int
    public let hosts: [String]
    public let port: Int
    public let token: String
    public let key: String
    public let name: String
    public let fp: String

    public static func parse(_ raw: String) -> PairingPayload? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let components = URLComponents(string: trimmed),
              components.scheme?.lowercased() == "botark",
              components.host?.lowercased() == "pair" else {
            return nil
        }
        var map: [String: String] = [:]
        for item in components.queryItems ?? [] {
            if let value = item.value {
                map[item.name] = value
            }
        }
        let hosts = (map["hosts"] ?? "")
            .split(separator: ",")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        guard !hosts.isEmpty,
              let port = Int(map["port"] ?? ""),
              port > 0, port <= 65535,
              let token = map["token"], !token.isEmpty,
              let key = map["key"], !key.isEmpty else {
            return nil
        }
        let version = Int(map["v"] ?? "1") ?? 1
        let name = (map["name"]?.isEmpty == false ? map["name"]! : "BotArk Desktop")
        let fp = map["fp"] ?? ""
        return PairingPayload(
            version: version,
            hosts: hosts,
            port: port,
            token: token,
            key: key,
            name: name,
            fp: fp
        )
    }
}

public struct PairApiResponse: Codable, Sendable {
    public let ok: Bool
    public let message: String?
    public let deviceId: String?
    public let deviceToken: String?
    public let hostName: String?
    public let fp: String?
    public let snapshot: WorkspaceSnapshot?
    public let directCredentialsEnc: String?
    public let capabilities: [String]?
}

public struct OfflineSyncOuterBundle: Codable, Sendable {
    public let format: String
    public let cipher: String
    public let hostName: String?
    public let fingerprint: String?
    public let exportedAtMs: Double?
    public let payload: String
}

public struct OfflineSyncInnerPayload: Codable, Sendable {
    public let version: Int
    public let exportedAtMs: Double
    public let hostName: String
    public let snapshot: WorkspaceSnapshot
    public let directCredentials: [DirectHermesCredential]?
}

public struct MobileWsEnvelope: Codable, Sendable {
    public let type: String
    public let snapshot: WorkspaceSnapshot?
    public let botId: String?
    public let accountId: String?
    public let messageId: String?
    public let text: String?
    public let tools: [SyncedToolCall]?
    public let media: [SyncedMediaPart]?
    public let message: SyncedMessage?
    public let isTyping: Bool?
    public let status: ConnectionStatus?
    public let detail: String?
    public let pending: [SyncedApproval]?
    public let decisions: [SyncedDecision]?
    public let capabilities: [String]?
}
