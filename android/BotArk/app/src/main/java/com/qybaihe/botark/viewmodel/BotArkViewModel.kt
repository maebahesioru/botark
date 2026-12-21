package com.qybaihe.botark.viewmodel

import com.qybaihe.botark.tr
import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.qybaihe.botark.model.BridgeConnectionState
import com.qybaihe.botark.model.ConnectionStatus
import com.qybaihe.botark.model.CreateRoomRequest
import com.qybaihe.botark.model.DecisionCardFeedback
import com.qybaihe.botark.model.DecisionRequestTracker
import com.qybaihe.botark.model.DirectHermesCredential
import com.qybaihe.botark.model.MOBILE_CAP_DECISIONS
import com.qybaihe.botark.model.MOBILE_CAP_ROOM_CREATE
import com.qybaihe.botark.model.MobileOutboundAttachment
import com.qybaihe.botark.model.MobileWsEnvelope
import com.qybaihe.botark.model.OfflineSyncInnerPayload
import com.qybaihe.botark.model.OfflineSyncOuterBundle
import com.qybaihe.botark.model.PairedDesktopInfo
import com.qybaihe.botark.model.PairingPayload
import com.qybaihe.botark.model.PendingApprovalItem
import com.qybaihe.botark.model.PlatformId
import com.qybaihe.botark.model.SyncedAccount
import com.qybaihe.botark.model.SyncedBot
import com.qybaihe.botark.model.SyncedDecision
import com.qybaihe.botark.model.SyncedDecisionOption
import com.qybaihe.botark.model.SyncedGroup
import com.qybaihe.botark.model.SyncedMediaPart
import com.qybaihe.botark.model.SyncedMessage
import com.qybaihe.botark.model.SyncedRoomMessage
import com.qybaihe.botark.model.WorkspaceSnapshot
import com.qybaihe.botark.service.DesktopBridgeClient
import com.qybaihe.botark.service.DesktopBridgeException
import com.qybaihe.botark.service.DirectHermesClient
import com.qybaihe.botark.service.SecureVault
import com.qybaihe.botark.service.SyncCrypto
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import java.util.UUID

data class BotArkUiState(
    val snapshot: WorkspaceSnapshot = WorkspaceSnapshot.EMPTY,
    val pairedDesktop: PairedDesktopInfo? = null,
    val directHermesCredentials: List<DirectHermesCredential> = emptyList(),
    val connectionState: BridgeConnectionState = BridgeConnectionState.Unpaired,
    val desktopCapabilities: Set<String> = emptySet(),
    val typingByBotId: Map<String, Boolean> = emptyMap(),
    val pairingBusy: Boolean = false,
    val creatingRoom: Boolean = false,
    val decidingDecisionIds: Set<String> = emptySet(),
    val decidingOptionByDecisionId: Map<String, String> = emptyMap(),
    val decisionFeedback: Map<String, DecisionCardFeedback> = emptyMap(),
    val lastError: String? = null
) {
    val pendingApprovals: List<PendingApprovalItem>
        get() {
            val out = mutableListOf<PendingApprovalItem>()
            for ((accountId, items) in snapshot.approvals) {
                val bot = snapshot.bots.firstOrNull { it.activeAccountId == accountId }
                val acc = snapshot.accounts[accountId]
                val platform = bot?.platformId ?: acc?.platformId ?: PlatformId.META_MUSE
                val name = bot?.name ?: acc?.displayName?.ifBlank { null } ?: platform.displayName
                items.filter { it.status == "pending" }.forEach { apr ->
                    out.add(PendingApprovalItem(accountId, name, platform, apr))
                }
            }
            return out
        }

    val supportsDecisionInbox: Boolean
        get() = connectionState.isBridgeConnected && desktopCapabilities.contains(MOBILE_CAP_DECISIONS)

    val pendingDecisions: List<SyncedDecision>
        get() = snapshot.decisions.orEmpty()
            .filter { it.isPending() }
            .sortedWith(compareBy<SyncedDecision> { it.createdAt }.thenBy { it.id })

    val standalonePendingApprovals: List<PendingApprovalItem>
        get() {
            val desktopDecisionKeys = snapshot.decisions.orEmpty()
                .mapNotNull { decision ->
                    decision.approvalId?.takeIf { it.isNotEmpty() }?.let { "${decision.accountId}:$it" }
                }
                .toSet()
            return pendingApprovals.filter { item ->
                "${item.accountId}:${item.approval.id}" !in desktopDecisionKeys &&
                    (item.accountId.startsWith("acc_and_") ||
                        directHermesCredentials.any { cred -> cred.accountId == item.accountId })
            }
        }

    val inboxBadgeCount: Int
        get() = if (supportsDecisionInbox) pendingDecisions.size + standalonePendingApprovals.size else pendingApprovals.size

    fun botName(forDecision: SyncedDecision): String {
        forDecision.botId?.let { botId ->
            snapshot.bots.firstOrNull { it.id == botId }?.let { return it.name }
        }
        snapshot.bots.firstOrNull { it.activeAccountId == forDecision.accountId }?.let { return it.name }
        snapshot.accounts[forDecision.accountId]?.displayName?.takeIf { it.isNotBlank() }?.let { return it }
        return forDecision.platform?.displayName ?: forDecision.sourceBadge
    }

    val hasStandaloneBots: Boolean
        get() = directHermesCredentials.isNotEmpty() || snapshot.bots.any { it.isStandaloneWeb }

    fun directCredential(forBot: SyncedBot): DirectHermesCredential? {
        if (forBot.platformId != PlatformId.HERMES) return null
        return directHermesCredentials.firstOrNull {
            it.accountId == forBot.activeAccountId || it.botId == forBot.id
        }
    }

    fun status(forBot: SyncedBot): ConnectionStatus {
        if (forBot.isStandaloneWeb) return ConnectionStatus.ONLINE
        val acc = snapshot.accounts[forBot.activeAccountId]
        if (acc != null) {
            if (!connectionState.isBridgeConnected && forBot.platformId == PlatformId.HERMES && directCredential(forBot) != null) {
                return ConnectionStatus.ONLINE
            }
            return acc.status
        }
        return if (directCredential(forBot) != null) ConnectionStatus.ONLINE else ConnectionStatus.OFFLINE
    }

    fun canSend(toBot: SyncedBot): Boolean {
        if (toBot.isStandaloneWeb) return true
        if (connectionState.isBridgeConnected) return true
        return directCredential(toBot) != null
    }

    fun shortTransportLabel(forBot: SyncedBot): String {
        if (forBot.isStandaloneWeb) return tr("独立直连")
        val cs = connectionState
        if (cs is BridgeConnectionState.Connected) return tr("${cs.hostName} · 桥接")
        if (directCredential(forBot) != null) return tr("Hermes 直连")
        return tr("离线")
    }

    val canCreateRooms: Boolean
        get() = connectionState.isBridgeConnected && desktopCapabilities.contains(MOBILE_CAP_ROOM_CREATE)

    val eligibleRoomBots: List<SyncedBot>
        get() = snapshot.bots.filter { bot ->
            bot.platformId.supportsCollabRooms &&
                !bot.isStandaloneWeb &&
                !bot.id.startsWith("bot_and_") &&
                directCredential(bot) == null &&
                status(bot).isLive
        }

    companion object {
        fun validateRoomCreation(
            title: String,
            goal: String,
            memberIds: List<String>,
            turnLimit: Int
        ): String? {
            val cleaned = memberIds.map { it.trim() }
            if (cleaned.any { it.isEmpty() } || cleaned.toSet().size != cleaned.size) {
                return tr("每位成员只能选择一次")
            }
            if (cleaned.size !in CreateRoomRequest.MIN_MEMBERS..CreateRoomRequest.MAX_MEMBERS) {
                return tr("请选择 ${CreateRoomRequest.MIN_MEMBERS}–${CreateRoomRequest.MAX_MEMBERS} 位成员")
            }
            if (title.trim().length > CreateRoomRequest.TITLE_MAX_CHARS) {
                return tr("群聊名称最多 ${CreateRoomRequest.TITLE_MAX_CHARS} 个字符")
            }
            if (goal.trim().length > CreateRoomRequest.GOAL_MAX_CHARS) {
                return tr("任务目标最多 ${CreateRoomRequest.GOAL_MAX_CHARS} 个字符")
            }
            if (turnLimit !in CreateRoomRequest.MIN_TURN_LIMIT..CreateRoomRequest.MAX_TURN_LIMIT) {
                return tr("轮数上限须为 ${CreateRoomRequest.MIN_TURN_LIMIT}–${CreateRoomRequest.MAX_TURN_LIMIT} 轮")
            }
            return null
        }
    }
}

class BotArkViewModel(application: Application) : AndroidViewModel(application) {
    private val vault = SecureVault(application)
    private val bridge = DesktopBridgeClient()
    private val directHermes = DirectHermesClient()
    private val json = Json { ignoreUnknownKeys = true }

    private val _uiState = MutableStateFlow(BotArkUiState())
    val uiState: StateFlow<BotArkUiState> = _uiState.asStateFlow()
    private val commandErrorChannel = Channel<String>(Channel.BUFFERED)
    val commandErrors = commandErrorChannel.receiveAsFlow()

    private var reconnectJob: Job? = null
    private var reconnectAttempt: Int = 0
    private val directJobs = mutableMapOf<String, Job>()
    private val pendingDesktopApprovals = mutableSetOf<Pair<String, String>>()
    private val pendingDecisionIds = mutableSetOf<String>()
    private val decisionRequestTracker = DecisionRequestTracker()
    private val feedbackJobs = mutableMapOf<String, Job>()

    init {
        val desktop = vault.loadPairedDesktop()
        val creds = vault.loadDirectHermesCredentials()
        val cached = vault.loadSnapshotCache()
        _uiState.value = BotArkUiState(
            snapshot = cached,
            pairedDesktop = desktop,
            directHermesCredentials = creds,
            connectionState = if (desktop != null) {
                BridgeConnectionState.Offline(desktop.hostName)
            } else {
                BridgeConnectionState.Unpaired
            }
        )
        if (desktop != null) {
            reconnectDesktop()
        }
    }

    fun pair(rawUri: String, onSuccess: () -> Unit = {}) {
        val payload = PairingPayload.parse(rawUri)
        if (payload == null) {
            _uiState.update { it.copy(lastError = tr("二维码格式无效，请扫描电脑端 BotArk 配对码")) }
            return
        }
        viewModelScope.launch {
            _uiState.update { it.copy(pairingBusy = true, lastError = null) }
            try {
                val (info, initialSnapshot, directCreds) = bridge.pair(payload)
                vault.savePairedDesktop(info)
                val mergedCreds = mergeDirectCreds(directCreds)
                val mergedSnap = mergeWithLocalStandalone(_uiState.value.snapshot, initialSnapshot)
                vault.saveSnapshotCache(mergedSnap)
                _uiState.update {
                    it.copy(
                        pairedDesktop = info,
                        directHermesCredentials = mergedCreds,
                        snapshot = mergedSnap,
                        connectionState = BridgeConnectionState.Connected(info.hostName, info.activeHost),
                        desktopCapabilities = info.serverCapabilities.orEmpty().toSet(),
                        pairingBusy = false,
                        lastError = null
                    )
                }
                openLiveSocket(info)
                onSuccess()
            } catch (e: Exception) {
                _uiState.update { it.copy(pairingBusy = false, lastError = e.message ?: tr("配对失败")) }
            }
        }
    }

    fun reconnectDesktop() {
        val desktop = _uiState.value.pairedDesktop ?: run {
            _uiState.update { it.copy(connectionState = BridgeConnectionState.Unpaired) }
            return
        }
        viewModelScope.launch {
            _uiState.update { it.copy(connectionState = BridgeConnectionState.Connecting, lastError = null) }
            val candidates = buildList {
                add(desktop.activeHost)
                desktop.candidateHosts.forEach { if (it !in this) add(it) }
            }
            val best = bridge.probeBestHost(candidates, desktop.port)
            if (best != null) {
                val updated = desktop.copy(activeHost = best)
                vault.savePairedDesktop(updated)
                try {
                    val fetched = bridge.fetchSnapshotState(updated)
                    val withCaps = updated.copy(serverCapabilities = fetched.capabilities)
                    vault.savePairedDesktop(withCaps)
                    val fresh = mergeWithLocalStandalone(_uiState.value.snapshot, fetched.snapshot)
                    vault.saveSnapshotCache(fresh)
                    reconnectAttempt = 0
                    _uiState.update {
                        it.copy(
                            pairedDesktop = withCaps,
                            snapshot = fresh,
                            connectionState = BridgeConnectionState.Connected(withCaps.hostName, best),
                            desktopCapabilities = fetched.capabilities.toSet()
                        )
                    }
                    openLiveSocket(withCaps)
                    return@launch
                } catch (e: DesktopBridgeException) {
                    _uiState.update {
                        it.copy(
                            lastError = e.message,
                            connectionState = BridgeConnectionState.Offline(updated.hostName)
                        )
                    }
                    return@launch
                } catch (e: Exception) {
                    _uiState.update { it.copy(lastError = e.message) }
                }
            }
            _uiState.update { it.copy(connectionState = BridgeConnectionState.Offline(desktop.hostName)) }
        }
    }

    fun unpairDesktop() {
        reconnectJob?.cancel()
        reconnectJob = null
        bridge.disconnectWebSocket()
        vault.clearPairedDesktop()
        pendingDecisionIds.clear()
        feedbackJobs.values.forEach { it.cancel() }
        feedbackJobs.clear()
        _uiState.update {
            it.copy(
                pairedDesktop = null,
                connectionState = BridgeConnectionState.Unpaired,
                desktopCapabilities = emptySet(),
                decidingDecisionIds = emptySet(),
                decidingOptionByDecisionId = emptyMap(),
                decisionFeedback = emptyMap()
            )
        }
    }

    fun wipeAllLocalData() {
        unpairDesktop()
        vault.clearDirectHermesCredentials()
        vault.clearSnapshotCache()
        _uiState.value = BotArkUiState()
    }

    fun importOfflineBundle(fileBytes: ByteArray, transferKey: String): Result<Int> {
        return runCatching {
            val outer = json.decodeFromString<OfflineSyncOuterBundle>(fileBytes.toString(Charsets.UTF_8))
            require(outer.format == "botark-sync-v1") { tr("不支持的同步包格式：${outer.format}") }
            val plain = SyncCrypto.decryptAesGcmCombined(outer.payload, transferKey).toString(Charsets.UTF_8)
            val inner = json.decodeFromString<OfflineSyncInnerPayload>(plain)
            val merged = mergeDirectCreds(inner.directCredentials.orEmpty())
            val mergedSnap = mergeWithLocalStandalone(_uiState.value.snapshot, inner.snapshot)
            vault.saveSnapshotCache(mergedSnap)
            _uiState.update {
                it.copy(
                    snapshot = mergedSnap,
                    directHermesCredentials = merged,
                    lastError = null
                )
            }
            mergedSnap.bots.size
        }
    }

    suspend fun addStandaloneHermes(
        name: String,
        baseUrl: String,
        apiKey: String?,
        model: String?
    ) {
        val normalized = DirectHermesClient.normalizeBaseUrl(baseUrl)
        val (_, defaultModel) = directHermes.probe(normalized, apiKey)
        val finalModel = model?.trim()?.takeIf { it.isNotEmpty() } ?: defaultModel
        val displayName = name.trim().ifEmpty { "Hermes" }
        val accountId = "acc_and_hermes_${UUID.randomUUID().toString().take(8)}"
        val botId = "bot_and_hermes_${UUID.randomUUID().toString().take(8)}"

        val cred = DirectHermesCredential(
            accountId = accountId,
            botId = botId,
            botName = displayName,
            baseUrl = normalized,
            apiKey = apiKey?.trim()?.takeIf { it.isNotEmpty() },
            model = finalModel,
            displayName = displayName
        )
        val mergedCreds = mergeDirectCreds(listOf(cred))

        _uiState.update { state ->
            val snap = state.snapshot
            val groups = if (snap.groups.isNotEmpty()) snap.groups else listOf(SyncedGroup("grp_standalone", tr("个人智能体")))
            val groupId = groups.first().id
            val newAccounts = snap.accounts.toMutableMap().apply {
                put(accountId, SyncedAccount(accountId, PlatformId.HERMES, displayName, normalized, ConnectionStatus.ONLINE))
            }
            val newBot = SyncedBot(
                id = botId,
                platformId = PlatformId.HERMES,
                name = displayName,
                groupId = groupId,
                activeAccountId = accountId,
                lastActivityAt = System.currentTimeMillis().toDouble()
            )
            val newMessages = snap.messages.toMutableMap().apply { putIfAbsent(botId, emptyList()) }
            val updatedSnap = snap.copy(
                groups = groups,
                accounts = newAccounts,
                bots = listOf(newBot) + snap.bots,
                messages = newMessages
            )
            vault.saveSnapshotCache(updatedSnap)
            state.copy(snapshot = updatedSnap, directHermesCredentials = mergedCreds)
        }
    }

    fun addStandaloneWebBot(
        platformId: PlatformId,
        name: String,
        customUrl: String? = null
    ): SyncedBot {
        val displayName = name.trim().ifEmpty { platformId.displayName }
        val rawUrl = customUrl?.trim()?.takeIf { it.isNotEmpty() } ?: platformId.defaultHomeUrl
        val finalUrl = if (rawUrl.startsWith("http://") || rawUrl.startsWith("https://")) {
            rawUrl
        } else {
            "https://$rawUrl"
        }
        val host = runCatching { java.net.URI(finalUrl).host }.getOrNull().orEmpty().ifBlank { finalUrl }
        val suffix = UUID.randomUUID().toString().take(8)
        val accountId = "acc_and_${platformId.wireId}_$suffix"
        val botId = "bot_and_${platformId.wireId}_$suffix"

        val newBot = SyncedBot(
            id = botId,
            platformId = platformId,
            name = displayName,
            groupId = _uiState.value.snapshot.groups.firstOrNull()?.id ?: "grp_standalone",
            activeAccountId = accountId,
            standaloneUrl = finalUrl,
            lastActivityAt = System.currentTimeMillis().toDouble()
        )

        _uiState.update { state ->
            val snap = state.snapshot
            val groups = if (snap.groups.isNotEmpty()) snap.groups else listOf(SyncedGroup("grp_standalone", tr("个人智能体")))
            val groupId = groups.first().id
            val resolvedBot = newBot.copy(groupId = groupId)
            val newAccounts = snap.accounts.toMutableMap().apply {
                put(accountId, SyncedAccount(accountId, platformId, displayName, host, ConnectionStatus.ONLINE))
            }
            val newMessages = snap.messages.toMutableMap().apply { putIfAbsent(botId, emptyList()) }
            val updatedSnap = snap.copy(
                groups = groups,
                accounts = newAccounts,
                bots = listOf(resolvedBot) + snap.bots,
                messages = newMessages
            )
            vault.saveSnapshotCache(updatedSnap)
            state.copy(snapshot = updatedSnap)
        }
        return newBot
    }

    fun removeStandaloneBot(botId: String) {
        _uiState.update { state ->
            val snap = state.snapshot
            val removed = snap.bots.firstOrNull { it.id == botId } ?: return@update state
            val newBots = snap.bots.filterNot { it.id == botId }
            val newAccounts = snap.accounts.toMutableMap().apply { remove(removed.activeAccountId) }
            val newMessages = snap.messages.toMutableMap().apply { remove(botId) }
            val updatedSnap = snap.copy(bots = newBots, accounts = newAccounts, messages = newMessages)
            val updatedCreds = state.directHermesCredentials.filterNot {
                it.botId == botId || it.accountId == removed.activeAccountId
            }
            vault.saveDirectHermesCredentials(updatedCreds)
            vault.saveSnapshotCache(updatedSnap)
            state.copy(snapshot = updatedSnap, directHermesCredentials = updatedCreds)
        }
    }

    fun sendMessage(
        bot: SyncedBot,
        text: String,
        attachments: List<MobileOutboundAttachment> = emptyList()
    ) {
        val trimmed = text.trim()
        if (trimmed.isEmpty() && attachments.isEmpty()) return
        val clientMsgId = "and_msg_${UUID.randomUUID()}"
        val optimisticMedia = attachments.takeIf { it.isNotEmpty() }?.map { att ->
            val kind = when {
                att.mimeType.startsWith("image/") -> "image"
                att.mimeType.startsWith("video/") -> "video"
                att.mimeType.startsWith("audio/") -> "audio"
                else -> "file"
            }
            SyncedMediaPart(
                kind = kind,
                path = att.dataUrl,
                name = att.name,
                mimeType = att.mimeType
            )
        }
        val userMsg = SyncedMessage(
            id = clientMsgId,
            botId = bot.id,
            accountId = bot.activeAccountId,
            role = "user",
            text = trimmed,
            createdAt = System.currentTimeMillis().toDouble(),
            delivery = "sending",
            media = optimisticMedia
        )
        val state = _uiState.value
        val desktop = state.pairedDesktop
        if (desktop != null && state.connectionState.isBridgeConnected) {
            appendOrUpdateMessage(bot.id, userMsg.copy(isLocalRelayMessage = true))
            viewModelScope.launch {
                try {
                    val messageId = bridge.sendMessage(desktop, bot.id, trimmed, clientMsgId, attachments)
                    if (messageId != clientMsgId) updateLocalRelayMessage(bot.id, clientMsgId) { null }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    updateLocalRelayMessage(bot.id, clientMsgId) {
                        it.copy(delivery = "failed", error = e.message ?: tr("发送失败"))
                    }
                }
            }
            return
        }
        appendOrUpdateMessage(bot.id, userMsg)

        if (attachments.isNotEmpty() && trimmed.isEmpty()) {
            markDelivery(bot.id, clientMsgId, "failed", tr("发送图片或视频需要连接电脑端"))
            return
        }

        val cred = state.directCredential(bot)
        if (cred != null) {
            markDelivery(bot.id, clientMsgId, "sent", null)
            setTyping(bot.id, true)
            directJobs[bot.id]?.cancel()
            directJobs[bot.id] = viewModelScope.launch {
                try {
                    val result = directHermes.streamChat(
                        credential = cred,
                        botId = bot.id,
                        sessionId = bot.activeSessionId,
                        text = trimmed,
                        onDelta = { msgId, partial, tools, sid ->
                            updateBotSession(bot.id, sid)
                            appendOrUpdateMessage(
                                bot.id,
                                SyncedMessage(
                                    id = msgId,
                                    botId = bot.id,
                                    accountId = bot.activeAccountId,
                                    role = "bot",
                                    text = partial,
                                    createdAt = System.currentTimeMillis().toDouble(),
                                    tools = tools.ifEmpty { null }
                                )
                            )
                        },
                        onApproval = { approvals ->
                            _uiState.update { st ->
                                val map = st.snapshot.approvals.toMutableMap()
                                map[bot.activeAccountId] = approvals
                                st.copy(snapshot = st.snapshot.copy(approvals = map))
                            }
                        }
                    )
                    updateBotSession(bot.id, result.sessionId)
                    appendOrUpdateMessage(
                        bot.id,
                        SyncedMessage(
                            id = result.messageId,
                            botId = bot.id,
                            accountId = bot.activeAccountId,
                            role = "bot",
                            text = result.finalText,
                            createdAt = System.currentTimeMillis().toDouble(),
                            tools = result.tools.ifEmpty { null }
                        )
                    )
                    setTyping(bot.id, false)
                    vault.saveSnapshotCache(_uiState.value.snapshot)
                } catch (e: Exception) {
                    setTyping(bot.id, false)
                    markDelivery(bot.id, clientMsgId, "failed", e.message)
                }
            }
            return
        }

        markDelivery(bot.id, clientMsgId, "failed", tr("电脑端未连接"))
    }

    fun stopGeneration(bot: SyncedBot) {
        directJobs.remove(bot.id)?.cancel()
        val desktop = _uiState.value.pairedDesktop
        if (desktop != null && _uiState.value.connectionState.isBridgeConnected) {
            launchDesktopCommand(tr("停止生成失败")) {
                bridge.stopGeneration(desktop, bot.id)
                setTyping(bot.id, false)
            }
        } else {
            setTyping(bot.id, false)
        }
    }

    fun startNewSession(bot: SyncedBot) {
        val desktop = _uiState.value.pairedDesktop
        if (desktop != null && _uiState.value.connectionState.isBridgeConnected) {
            launchDesktopCommand(tr("新建会话失败")) { bridge.startNewSession(desktop, bot.id) }
        } else {
            _uiState.update { st ->
                val bots = st.snapshot.bots.map {
                    if (it.id == bot.id) it.copy(activeSessionId = null) else it
                }
                val msgs = st.snapshot.messages.toMutableMap().apply { put(bot.id, emptyList()) }
                val updated = st.snapshot.copy(bots = bots, messages = msgs)
                vault.saveSnapshotCache(updated)
                st.copy(snapshot = updated)
            }
        }
    }

    fun sendRoomMessage(roomId: String, text: String) {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) return
        val state = _uiState.value
        val desktop = state.pairedDesktop
        if (desktop == null || !state.connectionState.isBridgeConnected) {
            viewModelScope.launch { commandErrorChannel.send(tr("请连接电脑端 BotArk 后在协作群中发消息")) }
            return
        }
        val clientMsgId = "and_room_${UUID.randomUUID()}"
        val userMsg = SyncedRoomMessage(
            id = clientMsgId,
            author = "User",
            text = trimmed,
            createdAt = System.currentTimeMillis().toDouble(),
            delivery = "sending",
            isLocalRelayMessage = true
        )
        updateLocalRelayRoomMessage(roomId, clientMsgId) { userMsg }
        viewModelScope.launch {
            try {
                val messageId = bridge.sendRoomMessage(desktop, roomId, trimmed, clientMsgId)
                if (messageId != clientMsgId) updateLocalRelayRoomMessage(roomId, clientMsgId) { null }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                updateLocalRelayRoomMessage(roomId, clientMsgId) {
                    it.copy(delivery = "failed", error = e.message ?: tr("发送失败"))
                }
            }
        }
    }

    fun stopRoom(roomId: String) {
        val desktop = _uiState.value.pairedDesktop
        if (desktop != null && _uiState.value.connectionState.isBridgeConnected) {
            launchDesktopCommand(tr("停止协作失败")) { bridge.stopRoom(desktop, roomId) }
        }
    }

    fun createRoom(
        title: String,
        goal: String,
        memberIds: List<String>,
        mode: String,
        turnLimit: Int,
        clientRequestId: String,
        onSuccess: (String) -> Unit,
        onError: (String) -> Unit
    ) {
        val validationError = BotArkUiState.validateRoomCreation(title, goal, memberIds, turnLimit)
        if (validationError != null) {
            onError(validationError)
            return
        }
        val state = _uiState.value
        val desktop = state.pairedDesktop
        if (!state.canCreateRooms || desktop == null) {
            onError(tr("当前电脑端暂不支持新建协作群，请更新 BotArk 电脑端并重新连接"))
            return
        }
        if (state.creatingRoom) return
        val request = CreateRoomRequest(
            memberIds = memberIds,
            clientRequestId = clientRequestId,
            mode = mode,
            turnLimit = turnLimit,
            title = title.trim().takeIf { it.isNotEmpty() },
            goal = goal.trim().takeIf { it.isNotEmpty() }
        )
        _uiState.update { it.copy(creatingRoom = true) }
        viewModelScope.launch {
            try {
                val response = bridge.createRoom(desktop, request)
                val roomId = response.roomId
                if (roomId.isNullOrBlank()) {
                    _uiState.update { it.copy(creatingRoom = false) }
                    onError(tr("电脑端返回数据无效：缺少协作群 ID"))
                    return@launch
                }
                _uiState.update { current ->
                    val created = response.room
                    val rooms = if (created == null) {
                        current.snapshot.rooms
                    } else {
                        val existingIdx = current.snapshot.rooms.indexOfFirst { it.id == created.id }
                        if (existingIdx >= 0) {
                            current.snapshot.rooms.toMutableList().apply { this[existingIdx] = created }
                        } else {
                            listOf(created) + current.snapshot.rooms
                        }
                    }
                    val nextSnapshot = current.snapshot.copy(rooms = rooms)
                    vault.saveSnapshotCache(nextSnapshot)
                    current.copy(snapshot = nextSnapshot, creatingRoom = false)
                }
                onSuccess(roomId)
            } catch (e: CancellationException) {
                _uiState.update { it.copy(creatingRoom = false) }
                throw e
            } catch (e: Exception) {
                _uiState.update { it.copy(creatingRoom = false) }
                onError(e.message ?: tr("创建协作群失败"))
            }
        }
    }

    private fun updateLocalRelayRoomMessage(
        roomId: String,
        messageId: String,
        change: (SyncedRoomMessage) -> SyncedRoomMessage?
    ) {
        _uiState.update { state ->
            val idx = state.snapshot.rooms.indexOfFirst { it.id == roomId }
            if (idx < 0) return@update state
            val room = state.snapshot.rooms[idx]
            val existingIdx = room.messages.indexOfFirst { it.id == messageId }
            val updated = if (existingIdx >= 0) {
                room.messages.mapNotNull { msg ->
                    if (msg.id == messageId && msg.isLocalRelayMessage) change(msg) else msg
                }
            } else {
                val created = change(
                    SyncedRoomMessage(id = messageId, author = "User", isLocalRelayMessage = true)
                )
                if (created != null) room.messages + created else room.messages
            }
            val rooms = state.snapshot.rooms.toMutableList().apply {
                this[idx] = room.copy(messages = updated)
            }
            state.copy(snapshot = state.snapshot.copy(rooms = rooms))
        }
    }

    fun decideApproval(item: PendingApprovalItem, decision: String) {
        val state = _uiState.value
        val desktop = state.pairedDesktop
        if (desktop != null && state.connectionState.isBridgeConnected) {
            launchDesktopCommand(tr("审批提交失败")) {
                val key = item.accountId to item.approval.id
                if (!pendingDesktopApprovals.add(key)) return@launchDesktopCommand
                try {
                    bridge.decideApproval(desktop, item.accountId, item.platformId, item.approval.id, decision)
                    dismissApproval(item)
                } finally {
                    pendingDesktopApprovals.remove(key)
                }
            }
        } else if (item.platformId == PlatformId.HERMES) {
            val credential = state.directHermesCredentials.firstOrNull { it.accountId == item.accountId } ?: return
            dismissApproval(item)
            viewModelScope.launch {
                runCatching { directHermes.decideApproval(credential, item.approval.id, decision) }
            }
        }
    }

    private fun dismissApproval(item: PendingApprovalItem) {
        _uiState.update { st ->
            val map = st.snapshot.approvals.toMutableMap()
            map[item.accountId] = map[item.accountId].orEmpty().filterNot { it.id == item.approval.id }
            st.copy(snapshot = st.snapshot.copy(approvals = map))
        }
    }

    fun decideDecision(decision: SyncedDecision, option: SyncedDecisionOption) {
        // Double-tap guard: ignore taps while this decision is already in flight.
        if (!pendingDecisionIds.add(decision.id)) return
        val state = _uiState.value
        val desktop = state.pairedDesktop
        if (desktop == null || !state.connectionState.isBridgeConnected) {
            pendingDecisionIds.remove(decision.id)
            _uiState.update {
                it.copy(
                    decisionFeedback = it.decisionFeedback + (decision.id to DecisionCardFeedback.Failed(tr("请连接电脑端 BotArk 后处理决策")))
                )
            }
            return
        }
        _uiState.update { st ->
            val clearedFeedback = if (st.decisionFeedback[decision.id] is DecisionCardFeedback.Failed) {
                st.decisionFeedback - decision.id
            } else {
                st.decisionFeedback
            }
            st.copy(
                decidingDecisionIds = st.decidingDecisionIds + decision.id,
                decidingOptionByDecisionId = st.decidingOptionByDecisionId + (decision.id to option.id),
                decisionFeedback = clearedFeedback
            )
        }
        val requestId = decisionRequestTracker.clientRequestId(decision.id, option.id)
        viewModelScope.launch {
            try {
                bridge.decideDecision(desktop, decision.id, option.id, requestId)
                decisionRequestTracker.clear(decision.id)
                removeDecisionOptimistically(decision.id)
                setTemporaryDecisionFeedback(decision.id, DecisionCardFeedback.Resolved(option.displayLabel))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val message = e.message ?: tr("决策提交失败")
                val lowered = message.lowercase()
                when {
                    lowered.contains("expired") || lowered.contains("过期") -> {
                        removeDecisionOptimistically(decision.id)
                        setTemporaryDecisionFeedback(decision.id, DecisionCardFeedback.Expired)
                    }
                    lowered.contains("already") || lowered.contains("no longer pending") || lowered.contains("已被处理") -> {
                        removeDecisionOptimistically(decision.id)
                        setTemporaryDecisionFeedback(decision.id, DecisionCardFeedback.AlreadyResolved)
                    }
                    else -> {
                        _uiState.update {
                            it.copy(decisionFeedback = it.decisionFeedback + (decision.id to DecisionCardFeedback.Failed(message)))
                        }
                    }
                }
                commandErrorChannel.send(message)
            } finally {
                pendingDecisionIds.remove(decision.id)
                _uiState.update {
                    it.copy(
                        decidingDecisionIds = it.decidingDecisionIds - decision.id,
                        decidingOptionByDecisionId = it.decidingOptionByDecisionId - decision.id
                    )
                }
            }
        }
    }

    private fun removeDecisionOptimistically(decisionId: String) {
        _uiState.update { st ->
            val next = st.snapshot.decisions?.filterNot { it.id == decisionId }
            val updated = st.copy(snapshot = st.snapshot.copy(decisions = next))
            vault.saveSnapshotCache(updated.snapshot)
            updated
        }
    }

    private fun setTemporaryDecisionFeedback(decisionId: String, feedback: DecisionCardFeedback) {
        feedbackJobs.remove(decisionId)?.cancel()
        _uiState.update { it.copy(decisionFeedback = it.decisionFeedback + (decisionId to feedback)) }
        feedbackJobs[decisionId] = viewModelScope.launch {
            delay(2_500L)
            feedbackJobs.remove(decisionId)
            _uiState.update { it.copy(decisionFeedback = it.decisionFeedback - decisionId) }
        }
    }

    private fun launchDesktopCommand(failure: String, action: suspend () -> Unit) {
        viewModelScope.launch {
            try {
                action()
            } catch (e: CancellationException) {
                throw e
            } catch (e: DesktopBridgeException) {
                commandErrorChannel.send(e.message ?: failure)
            } catch (_: Exception) {
                commandErrorChannel.send(failure)
            }
        }
    }

    private fun openLiveSocket(desktop: PairedDesktopInfo) {
        reconnectJob?.cancel()
        bridge.connectWebSocket(
            desktop = desktop,
            onEvent = { env -> handleWsEnvelope(env) },
            onDisconnect = {
                val current = _uiState.value.pairedDesktop ?: return@connectWebSocket
                _uiState.update { it.copy(connectionState = BridgeConnectionState.Offline(current.hostName)) }
                reconnectJob?.cancel()
                reconnectAttempt = (reconnectAttempt + 1).coerceAtMost(4)
                val delayMs = (3_000L shl (reconnectAttempt - 1).coerceAtLeast(0)).coerceAtMost(24_000L)
                reconnectJob = viewModelScope.launch {
                    delay(delayMs)
                    if (_uiState.value.pairedDesktop != null) reconnectDesktop()
                }
            }
        )
    }

    private fun handleWsEnvelope(env: MobileWsEnvelope) {
        when (env.type) {
            "snapshot" -> env.snapshot?.let { snap ->
                _uiState.update {
                    it.copy(
                        snapshot = mergeWithLocalStandalone(it.snapshot, snap),
                        desktopCapabilities = env.capabilities?.toSet() ?: it.desktopCapabilities
                    )
                }
                vault.saveSnapshotCache(_uiState.value.snapshot)
            }
            "message_delta" -> {
                val botId = env.botId ?: return
                val msgId = env.messageId ?: return
                setTyping(botId, true)
                appendOrUpdateMessage(
                    botId,
                    SyncedMessage(
                        id = msgId,
                        botId = botId,
                        accountId = env.accountId.orEmpty(),
                        role = "bot",
                        text = env.text.orEmpty(),
                        createdAt = System.currentTimeMillis().toDouble(),
                        tools = env.tools,
                        media = env.media
                    )
                )
            }
            "message" -> {
                val botId = env.botId ?: return
                val msg = env.message ?: return
                setTyping(botId, false)
                appendOrUpdateMessage(botId, msg)
                vault.saveSnapshotCache(_uiState.value.snapshot)
            }
            "typing" -> {
                val botId = env.botId ?: return
                env.isTyping?.let { setTyping(botId, it) }
            }
            "status" -> {
                val accId = env.accountId ?: return
                val st = env.status ?: return
                _uiState.update { state ->
                    val existing = state.snapshot.accounts[accId] ?: return@update state
                    val map = state.snapshot.accounts.toMutableMap()
                    map[accId] = existing.copy(status = st, statusDetail = env.detail)
                    state.copy(snapshot = state.snapshot.copy(accounts = map))
                }
            }
            "approvals" -> {
                val accId = env.accountId ?: return
                val pending = env.pending ?: return
                _uiState.update { state ->
                    val map = state.snapshot.approvals.toMutableMap()
                    map[accId] = pending
                    state.copy(snapshot = state.snapshot.copy(approvals = map))
                }
            }
            "decisions" -> {
                val decisions = env.decisions ?: return
                _uiState.update { state ->
                    state.copy(snapshot = state.snapshot.copy(decisions = decisions))
                }
            }
        }
    }

    private fun mergeWithLocalStandalone(
        current: WorkspaceSnapshot,
        desktop: WorkspaceSnapshot
    ): WorkspaceSnapshot {
        val incoming = desktop.carryingLocalRelayMessages(current)
        val incomingIds = incoming.bots.mapTo(hashSetOf()) { it.id }
        val localOnly = current.bots.filter {
            (it.isStandaloneWeb || it.id.startsWith("bot_and_")) && it.id !in incomingIds
        }
        if (localOnly.isEmpty()) return incoming
        val groups = if (incoming.groups.isNotEmpty()) incoming.groups else listOf(SyncedGroup("grp_standalone", tr("个人智能体")))
        val fallbackGroupId = groups.first().id
        val groupIds = groups.mapTo(hashSetOf()) { it.id }
        val accounts = incoming.accounts.toMutableMap()
        val messages = incoming.messages.toMutableMap()
        val extraBots = localOnly.map { bot ->
            current.accounts[bot.activeAccountId]?.let { accounts[bot.activeAccountId] = it }
            current.messages[bot.id]?.let { messages[bot.id] = it }
            if (bot.groupId in groupIds) bot else bot.copy(groupId = fallbackGroupId)
        }
        return incoming.copy(
            groups = groups,
            accounts = accounts,
            bots = incoming.bots + extraBots,
            messages = messages
        )
    }

    private fun mergeDirectCreds(incoming: List<DirectHermesCredential>): List<DirectHermesCredential> {
        if (incoming.isEmpty()) return _uiState.value.directHermesCredentials
        val map = _uiState.value.directHermesCredentials.associateBy { it.accountId }.toMutableMap()
        incoming.forEach { map[it.accountId] = it }
        val merged = map.values.toList()
        vault.saveDirectHermesCredentials(merged)
        return merged
    }

    private fun appendOrUpdateMessage(botId: String, msg: SyncedMessage) {
        _uiState.update { st ->
            val list = st.snapshot.messages[botId].orEmpty().toMutableList()
            val idx = list.indexOfFirst { it.id == msg.id }
            if (idx >= 0) list[idx] = msg else list.add(msg)
            val map = st.snapshot.messages.toMutableMap().apply { put(botId, list) }
            st.copy(snapshot = st.snapshot.copy(messages = map))
        }
    }

    private fun markDelivery(botId: String, messageId: String, delivery: String, error: String?) {
        _uiState.update { st ->
            val list = st.snapshot.messages[botId].orEmpty().map {
                if (it.id == messageId) it.copy(delivery = delivery, error = error) else it
            }
            val map = st.snapshot.messages.toMutableMap().apply { put(botId, list) }
            st.copy(snapshot = st.snapshot.copy(messages = map))
        }
    }

    private fun updateLocalRelayMessage(botId: String, messageId: String, change: (SyncedMessage) -> SyncedMessage?) {
        _uiState.update { state ->
            val list = state.snapshot.messages[botId] ?: return@update state
            val updated = list.mapNotNull { message ->
                if (message.id == messageId && message.isLocalRelayMessage) change(message) else message
            }
            state.copy(snapshot = state.snapshot.copy(messages = state.snapshot.messages + (botId to updated)))
        }
    }

    private fun setTyping(botId: String, typing: Boolean) {
        _uiState.update { st ->
            val map = st.typingByBotId.toMutableMap().apply { put(botId, typing) }
            st.copy(typingByBotId = map)
        }
    }

    private fun updateBotSession(botId: String, sessionId: String?) {
        if (sessionId.isNullOrBlank()) return
        _uiState.update { st ->
            val bots = st.snapshot.bots.map {
                if (it.id == botId) it.copy(activeSessionId = sessionId) else it
            }
            st.copy(snapshot = st.snapshot.copy(bots = bots))
        }
    }

    override fun onCleared() {
        bridge.disconnectWebSocket()
        super.onCleared()
    }
}
