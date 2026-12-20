package com.qybaihe.botark.service

import com.qybaihe.botark.tr
import android.os.Build
import com.qybaihe.botark.model.CreateRoomApiResponse
import com.qybaihe.botark.model.CreateRoomRequest
import com.qybaihe.botark.model.DecideDecisionApiResponse
import com.qybaihe.botark.model.DecideDecisionRequest
import com.qybaihe.botark.model.DirectHermesCredential
import com.qybaihe.botark.model.MobileOutboundAttachment
import com.qybaihe.botark.model.MobileWsEnvelope
import com.qybaihe.botark.model.PairApiResponse
import com.qybaihe.botark.model.PairedDesktopInfo
import com.qybaihe.botark.model.PairingPayload
import com.qybaihe.botark.model.PlatformId
import com.qybaihe.botark.model.SnapshotFetchResult
import com.qybaihe.botark.model.WorkspaceSnapshot
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.HttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.TimeUnit

class DesktopBridgeException(message: String, val unauthorized: Boolean = false) : Exception(message)

@Serializable
private data class PairRequestBody(
    val pairToken: String,
    val deviceName: String,
    val deviceModel: String
)

@Serializable
private data class SendMessageBody(
    val text: String,
    val clientMessageId: String,
    val attachments: List<MobileOutboundAttachment>? = null
)

@Serializable
private data class ApprovalDecisionBody(
    val platformId: String,
    val decision: String
)

@Serializable
private data class SnapshotApiResponse(
    val ok: Boolean = false,
    val snapshot: WorkspaceSnapshot? = null,
    val capabilities: List<String>? = null
)

@Serializable
private data class DesktopCommandResponse(val messageId: String? = null, val message: String? = null)

class DesktopBridgeClient internal constructor(private val client: OkHttpClient) {
    constructor() : this(
        OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .pingInterval(20, TimeUnit.SECONDS)
            .build()
    )

    companion object {
        /**
         * Advertised to the desktop:
         * - `orca-platform-v1`: this build can decode Orca bots/accounts/room members.
         * - `room-create-v1`: this build can create collaboration rooms when the
         *   desktop echoes the capability back.
         * - `decisions-v1`: this build renders unified Decision Inbox quick replies
         *   when the desktop echoes `decisions-v1`; older desktops use legacy approvals.
         */
        const val CAPS_QUERY = "caps=orca-platform-v1,room-create-v1,decisions-v1"
    }

    private val json = Json { ignoreUnknownKeys = true }
    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    private val probeClient = OkHttpClient.Builder()
        .connectTimeout(2500, TimeUnit.MILLISECONDS)
        .readTimeout(2500, TimeUnit.MILLISECONDS)
        .build()

    @Volatile
    private var activeSocket: WebSocket? = null

    /**
     * Probes all LAN / Hotspot / Tailscale IPs in parallel and returns the first healthy host.
     */
    suspend fun probeBestHost(hosts: List<String>, port: Int): String? = coroutineScope {
        val candidates = hosts.distinct()
        val deferred = candidates.map { host ->
            async(Dispatchers.IO) {
                val req = Request.Builder()
                    .url("${httpScheme(port)}://$host:$port/api/mobile/v1/ping")
                    .get()
                    .build()
                runCatching {
                    probeClient.newCall(req).execute().use { resp ->
                        if (!resp.isSuccessful) return@use null
                        val body = resp.body?.string().orEmpty()
                        val obj = json.decodeFromString<JsonObject>(body)
                        if (obj["ok"]?.jsonPrimitive?.booleanOrNull == true) host else null
                    }
                }.getOrNull()
            }
        }
        deferred.awaitAll().firstOrNull { it != null }
    }

    private fun isFunnelPort(port: Int): Boolean = port == 443 || port == 8443 || port == 10000

    internal fun httpScheme(port: Int): String = if (isFunnelPort(port)) "https" else "http"

    internal fun wsScheme(port: Int): String = if (isFunnelPort(port)) "wss" else "ws"

    internal fun pairUrl(host: String, port: Int): String =
        "${httpScheme(port)}://$host:$port/api/mobile/v1/pair?$CAPS_QUERY"

    internal fun snapshotUrl(desktop: PairedDesktopInfo): String =
        "${httpScheme(desktop.port)}://${desktop.activeHost}:${desktop.port}/api/mobile/v1/snapshot?$CAPS_QUERY"

    internal fun webSocketUrl(desktop: PairedDesktopInfo): String =
        "${wsScheme(desktop.port)}://${desktop.activeHost}:${desktop.port}/api/mobile/v1/ws?token=${desktop.deviceToken}&$CAPS_QUERY"

    internal fun createRoomUrl(desktop: PairedDesktopInfo): String =
        "${httpScheme(desktop.port)}://${desktop.activeHost}:${desktop.port}/api/mobile/v1/rooms"

    internal fun decisionUrl(desktop: PairedDesktopInfo, decisionId: String): String =
        HttpUrl.Builder()
            .scheme("http")
            .host(desktop.activeHost)
            .port(desktop.port)
            .addPathSegments("api/mobile/v1/decisions")
            .addPathSegment(decisionId)
            .addPathSegment("decide")
            .build()
            .toString()

    suspend fun pair(
        payload: PairingPayload
    ): Triple<PairedDesktopInfo, WorkspaceSnapshot, List<DirectHermesCredential>> = withContext(Dispatchers.IO) {
        val activeHost = probeBestHost(payload.hosts, payload.port)
            ?: throw DesktopBridgeException(
                tr("无法连接电脑端（${payload.hosts.joinToString(", ")}），请确认在同一 Wi-Fi / Tailscale 下")
            )

        val deviceName = "${Build.MANUFACTURER.replaceFirstChar { it.uppercase() }} ${Build.MODEL}".trim()
        val bodyJson = json.encodeToString(
            PairRequestBody(
                pairToken = payload.token,
                deviceName = deviceName.ifBlank { "Android" },
                deviceModel = "Android ${Build.VERSION.RELEASE}"
            )
        )

        val req = Request.Builder()
            .url(pairUrl(activeHost, payload.port))
            .post(bodyJson.toRequestBody(jsonMedia))
            .build()

        val respBody = client.newCall(req).execute().use { resp ->
            val raw = resp.body?.string().orEmpty()
            val parsed = runCatching { json.decodeFromString<PairApiResponse>(raw) }.getOrNull()
                ?: throw DesktopBridgeException(tr("电脑端返回数据无效（HTTP ${resp.code}）"))
            if (!resp.isSuccessful || !parsed.ok || parsed.deviceId.isNullOrBlank() || parsed.deviceToken.isNullOrBlank()) {
                throw DesktopBridgeException(parsed.message?.let { tr(it) } ?: tr("配对失败（HTTP ${resp.code}）"))
            }
            parsed
        }

        val directCreds = respBody.directCredentialsEnc?.takeIf { it.isNotBlank() }?.let { enc ->
            runCatching {
                val plain = SyncCrypto.decryptAesGcmCombined(enc, payload.key).toString(Charsets.UTF_8)
                json.decodeFromString<List<DirectHermesCredential>>(plain)
            }.getOrDefault(emptyList())
        } ?: emptyList()

        val info = PairedDesktopInfo(
            deviceId = respBody.deviceId!!,
            deviceToken = respBody.deviceToken!!,
            hostName = respBody.hostName ?: payload.name,
            activeHost = activeHost,
            candidateHosts = payload.hosts,
            port = payload.port,
            fingerprint = respBody.fp ?: payload.fp,
            pairedAtMs = System.currentTimeMillis().toDouble(),
            serverCapabilities = respBody.capabilities
        )
        Triple(info, respBody.snapshot ?: WorkspaceSnapshot.EMPTY, directCreds)
    }

    suspend fun fetchSnapshot(desktop: PairedDesktopInfo): WorkspaceSnapshot =
        fetchSnapshotState(desktop).snapshot

    suspend fun fetchSnapshotState(desktop: PairedDesktopInfo): SnapshotFetchResult = withContext(Dispatchers.IO) {
        val req = Request.Builder()
            .url(snapshotUrl(desktop))
            .header("Authorization", "Bearer ${desktop.deviceToken}")
            .get()
            .build()

        client.newCall(req).execute().use { resp ->
            if (resp.code == 401) throw DesktopBridgeException(tr("设备授权已失效，请重新扫码"), unauthorized = true)
            if (!resp.isSuccessful) throw DesktopBridgeException(tr("同步失败（HTTP ${resp.code}）"))
            val raw = resp.body?.string().orEmpty()
            val parsed = json.decodeFromString<SnapshotApiResponse>(raw)
            SnapshotFetchResult(
                snapshot = parsed.snapshot ?: WorkspaceSnapshot.EMPTY,
                capabilities = parsed.capabilities.orEmpty()
            )
        }
    }

    suspend fun sendMessage(
        desktop: PairedDesktopInfo,
        botId: String,
        text: String,
        clientMessageId: String,
        attachments: List<MobileOutboundAttachment> = emptyList()
    ): String? {
        val body = json.encodeToString(
            SendMessageBody(
                text = text,
                clientMessageId = clientMessageId,
                attachments = attachments.takeIf { it.isNotEmpty() }
            )
        )
        return postCommand(desktop, "bots", botId, "send", failure = tr("发送失败"), body = body.toRequestBody(jsonMedia))?.messageId
    }

    suspend fun stopGeneration(desktop: PairedDesktopInfo, botId: String) {
        postCommand(desktop, "bots", botId, "stop", failure = tr("停止生成失败"))
    }

    suspend fun startNewSession(desktop: PairedDesktopInfo, botId: String) {
        postCommand(desktop, "bots", botId, "new-session", failure = tr("新建会话失败"))
    }

    suspend fun sendRoomMessage(
        desktop: PairedDesktopInfo,
        roomId: String,
        text: String,
        clientMessageId: String
    ): String? {
        val body = json.encodeToString(
            SendMessageBody(text = text, clientMessageId = clientMessageId)
        )
        return postCommand(desktop, "rooms", roomId, "send", failure = tr("发送失败"), body = body.toRequestBody(jsonMedia))?.messageId
    }

    suspend fun stopRoom(desktop: PairedDesktopInfo, roomId: String) {
        postCommand(desktop, "rooms", roomId, "stop", failure = tr("停止协作失败"))
    }

    suspend fun createRoom(
        desktop: PairedDesktopInfo,
        request: CreateRoomRequest
    ): CreateRoomApiResponse = withContext(Dispatchers.IO) {
        val body = json.encodeToString(request).toRequestBody(jsonMedia)
        val req = Request.Builder()
            .url(createRoomUrl(desktop))
            .header("Authorization", "Bearer ${desktop.deviceToken}")
            .post(body)
            .build()
        client.newCall(req).execute().use { resp ->
            if (resp.code == 401) throw DesktopBridgeException(tr("授权已失效"), unauthorized = true)
            val payload = runCatching {
                json.decodeFromString<CreateRoomApiResponse>(resp.body?.string().orEmpty())
            }.getOrNull()
            if (!resp.isSuccessful || payload == null || !payload.ok || payload.roomId.isNullOrBlank()) {
                throw DesktopBridgeException(payload?.message?.let { tr(it) } ?: tr("创建协作群失败（HTTP ${resp.code}）"))
            }
            payload
        }
    }

    suspend fun decideApproval(
        desktop: PairedDesktopInfo,
        accountId: String,
        platformId: PlatformId,
        approvalId: String,
        decision: String
    ) {
        val body = json.encodeToString(ApprovalDecisionBody(platformId.wireId, decision))
        postCommand(
            desktop, "approvals", accountId, approvalId,
            failure = tr("审批提交失败"), body = body.toRequestBody(jsonMedia)
        )
    }

    suspend fun decideDecision(
        desktop: PairedDesktopInfo,
        decisionId: String,
        optionId: String,
        clientRequestId: String
    ): DecideDecisionApiResponse = withContext(Dispatchers.IO) {
        val body = json.encodeToString(DecideDecisionRequest(optionId, clientRequestId))
            .toRequestBody(jsonMedia)
        val req = Request.Builder()
            .url(decisionUrl(desktop, decisionId))
            .header("Authorization", "Bearer ${desktop.deviceToken}")
            .post(body)
            .build()
        client.newCall(req).execute().use { resp ->
            if (resp.code == 401) throw DesktopBridgeException("设备授权已失效，请重新扫码", unauthorized = true)
            val payload = runCatching {
                json.decodeFromString<DecideDecisionApiResponse>(resp.body?.string().orEmpty())
            }.getOrNull()
            if (!resp.isSuccessful || payload == null || !payload.ok) {
                throw DesktopBridgeException(payload?.message ?: "决策提交失败（HTTP ${resp.code}）")
            }
            payload
        }
    }

    private suspend fun postCommand(
        desktop: PairedDesktopInfo,
        vararg path: String,
        failure: String,
        body: RequestBody = ByteArray(0).toRequestBody()
    ) = withContext(Dispatchers.IO) {
        val url = HttpUrl.Builder()
            .scheme(httpScheme(desktop.port))
            .host(desktop.activeHost)
            .port(desktop.port)
            .addPathSegments("api/mobile/v1")
            .apply { path.forEach { addPathSegment(it) } }
            .build()
        val req = Request.Builder()
            .url(url)
            .header("Authorization", "Bearer ${desktop.deviceToken}")
            .post(body)
            .build()
        client.newCall(req).execute().use { resp ->
            if (resp.code == 401) throw DesktopBridgeException(tr("授权已失效"), unauthorized = true)
            val payload = runCatching {
                json.decodeFromString<DesktopCommandResponse>(resp.body?.string().orEmpty())
            }.getOrNull()
            if (!resp.isSuccessful) throw DesktopBridgeException(payload?.message?.let { tr(it) } ?: "$failure（HTTP ${resp.code}）")
            payload
        }
    }

    fun connectWebSocket(
        desktop: PairedDesktopInfo,
        onEvent: (MobileWsEnvelope) -> Unit,
        onDisconnect: () -> Unit
    ) {
        disconnectWebSocket()
        val req = Request.Builder()
            .url(webSocketUrl(desktop))
            .build()
        activeSocket = client.newWebSocket(req, object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                runCatching { json.decodeFromString<MobileWsEnvelope>(text) }
                    .onSuccess(onEvent)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (activeSocket === webSocket) {
                    activeSocket = null
                    onDisconnect()
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (activeSocket === webSocket) {
                    activeSocket = null
                    onDisconnect()
                }
            }
        })
    }

    fun disconnectWebSocket() {
        activeSocket?.close(1000, "client_disconnect")
        activeSocket = null
    }
}
