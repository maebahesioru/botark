package com.qybaihe.botark

import com.qybaihe.botark.model.BridgeConnectionState
import com.qybaihe.botark.model.ConnectionStatus
import com.qybaihe.botark.model.CreateRoomApiResponse
import com.qybaihe.botark.model.CreateRoomRequest
import com.qybaihe.botark.model.DecideDecisionApiResponse
import com.qybaihe.botark.model.DecisionRequestTracker
import com.qybaihe.botark.model.DirectHermesCredential
import com.qybaihe.botark.model.MOBILE_CAP_DECISIONS
import com.qybaihe.botark.model.MOBILE_CAP_ROOM_CREATE
import com.qybaihe.botark.model.MobileWsEnvelope
import com.qybaihe.botark.model.PairApiResponse
import com.qybaihe.botark.model.PairedDesktopInfo
import com.qybaihe.botark.model.PairingPayload
import com.qybaihe.botark.model.PlatformId
import com.qybaihe.botark.model.RoomCreateRequestTracker
import com.qybaihe.botark.model.SyncedAccount
import com.qybaihe.botark.model.SyncedApproval
import com.qybaihe.botark.model.SyncedBot
import com.qybaihe.botark.model.SyncedDecision
import com.qybaihe.botark.model.SyncedDecisionOption
import com.qybaihe.botark.model.SyncedMessage
import com.qybaihe.botark.model.SyncedRoom
import com.qybaihe.botark.model.SyncedRoomMember
import com.qybaihe.botark.model.SyncedRoomMessage
import com.qybaihe.botark.model.WorkspaceSnapshot
import com.qybaihe.botark.service.DirectHermesClient
import com.qybaihe.botark.service.HermesSseParser
import com.qybaihe.botark.service.SyncCrypto
import com.qybaihe.botark.ui.screens.RoomMentionAutocomplete
import com.qybaihe.botark.viewmodel.BotArkUiState
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SyncProtocolTest {
    @Test
    fun desktopSnapshotReconcilesOptimisticSendById() {
        val bot = SyncedBot("bot", PlatformId.HERMES, "Fixture", activeAccountId = "account", activeSessionId = "session")
        val pending = SyncedMessage("client-id", "bot", role = "user", text = "Draft", delivery = "sending", isLocalRelayMessage = true)
        val desktop = WorkspaceSnapshot(bots = listOf(bot))
        val current = desktop.copy(messages = mapOf("bot" to listOf(pending)))

        val merged = desktop.carryingLocalRelayMessages(current)
        assertEquals(listOf(pending), merged.messages["bot"])
        assertEquals(emptyList<SyncedMessage>(), merged.withoutLocalRelayMessages().messages["bot"])

        val confirmed = pending.copy(isLocalRelayMessage = false, delivery = "failed")
        val desktopWithReceipt = desktop.copy(messages = mapOf("bot" to listOf(confirmed)))
        assertEquals(listOf(confirmed), desktopWithReceipt.carryingLocalRelayMessages(current).messages["bot"])

        val fresh = desktop.copy(bots = listOf(bot.copy(activeSessionId = "new-session")))
        assertNull(fresh.carryingLocalRelayMessages(current).messages["bot"])
    }

    @Test
    fun parseValidPairingUriWithLanAndTailscaleHosts() {
        val uri = "botark://pair?v=1&hosts=192.168.1.24,100.88.12.5&port=19472&token=abc123token&key=QkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkI&name=MacBook%20Pro&fp=9A12BC34"
        val payload = PairingPayload.parse(uri)
        assertNotNull(payload)
        assertEquals(1, payload!!.version)
        assertEquals(listOf("192.168.1.24", "100.88.12.5"), payload.hosts)
        assertEquals(19472, payload.port)
        assertEquals("abc123token", payload.token)
        assertEquals("MacBook Pro", payload.name)
        assertEquals("9A12BC34", payload.fp)
    }

    @Test
    fun rejectInvalidPairingUris() {
        assertNull(PairingPayload.parse("https://example.com/pair"))
        assertNull(PairingPayload.parse("botark://other?hosts=127.0.0.1&port=19472&token=x&key=y"))
        assertNull(PairingPayload.parse("botark://pair?hosts=&port=19472&token=x&key=y"))
        assertNull(PairingPayload.parse("botark://pair?hosts=127.0.0.1&port=99999&token=x&key=y"))
    }

    /**
     * Exact 3-way cross-platform vector: Node.js (`mobileSyncCrypto.ts`) <-> Swift CryptoKit <-> Kotlin JCA AES-256-GCM.
     * Key = 32 x 0x42 (base64url), IV = 12 x 0x11, Plaintext = "BotArk-Zero-Server-2026".
     */
    @Test
    fun crossPlatformNodeAesGcmDecryptionVector() {
        val keyB64Url = "QkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkI"
        val nodeCombined = "ERERERERERERERER8QhfUh+nrX1Z7heaMOWG40BHL9Jxa+Y1CErghXDNameMDktFOYBf"

        val plain = SyncCrypto.decryptAesGcmCombined(nodeCombined, keyB64Url).toString(Charsets.UTF_8)
        assertEquals("BotArk-Zero-Server-2026", plain)

        val iv = ByteArray(12) { 0x11.toByte() }
        val reEncrypted = SyncCrypto.encryptAesGcmCombined(
            "BotArk-Zero-Server-2026".toByteArray(Charsets.UTF_8),
            keyB64Url,
            iv
        )
        assertEquals(nodeCombined, reEncrypted)
    }

    @Test
    fun aesGcmRejectsWrongKey() {
        val wrongKey = SyncCrypto.encodeBase64Url(ByteArray(32) { 0x99.toByte() })
        val nodeCombined = "ERERERERERERERER8QhfUh+nrX1Z7heaMOWG40BHL9Jxa+Y1CErghXDNameMDktFOYBf"
        assertThrows(Exception::class.java) {
            SyncCrypto.decryptAesGcmCombined(nodeCombined, wrongKey)
        }
    }

    @Test
    fun hermesSseParserHandlesCrlfAndEvents() {
        val parser = HermesSseParser()
        assertNull(parser.feedLine(": keepalive\r"))
        assertNull(parser.feedLine("event: assistant.delta\r"))
        assertNull(parser.feedLine("data: {\"delta\":\"Hello\"}\r"))
        val first = parser.feedLine("\r")
        assertEquals("assistant.delta", first?.event)
        assertEquals("{\"delta\":\"Hello\"}", first?.data)

        assertNull(parser.feedLine("event: approval.request"))
        assertNull(parser.feedLine("data: {\"request_id\":\"req_1\"}"))
        val second = parser.feedLine("")
        assertEquals("approval.request", second?.event)
        assertEquals("{\"request_id\":\"req_1\"}", second?.data)
    }

    @Test
    fun normalizeDirectHermesUrls() {
        assertEquals("http://127.0.0.1:8642", DirectHermesClient.normalizeBaseUrl("127.0.0.1:8642/v1/chat/completions"))
        assertEquals("https://hermes.ts.net:8642", DirectHermesClient.normalizeBaseUrl("https://hermes.ts.net:8642/v1/"))
    }

    @Test
    fun decodesCollaborationRoomsAndToleratesLegacySnapshotsAndUnknownPlatforms() {
        val json = Json { ignoreUnknownKeys = true }
        val legacy = json.decodeFromString<WorkspaceSnapshot>(
            """{"version":1,"updatedAtMs":1,"hostName":"Mac","groups":[],"bots":[],"accounts":{},"messages":{},"approvals":{}}"""
        )
        assertEquals(emptyList<SyncedRoom>(), legacy.rooms)

        val decoded = json.decodeFromString<WorkspaceSnapshot>(
            """
            {
              "version": 1,
              "rooms": [{
                "id": "room_1",
                "title": "发布评审",
                "mode": "auto",
                "coordinatorId": "bot_grok",
                "goal": "请审阅发布方案",
                "running": true,
                "speaker": "Grok 研究员",
                "turn": 2,
                "turnLimit": 8,
                "taskCounts": {"open": 1, "working": 1, "done": 1, "failed": 0, "total": 2},
                "members": [
                  {"botId": "bot_grok", "name": "Grok 研究员", "platformId": "grok", "role": "coordinator", "state": "working"},
                  {"botId": "bot_future", "name": "Future 成员", "platformId": "future-platform", "role": "member", "state": "done"}
                ],
                "messages": [{"id": "m1", "author": "User", "text": "@Grok 研究员 请审阅"}]
              }]
            }
            """.trimIndent()
        )
        val room = decoded.rooms.first()
        assertEquals("发布评审", room.title)
        assertEquals(PlatformId.GROK, room.members[0].platform)
        assertNull(room.members[1].platform)
        assertEquals("future-platform", room.members[1].platformId)
        assertEquals(1, room.taskCounts.working)
    }

    @Test
    fun decodesDesktopAndStandalonePlatformWireIds() {
        val json = Json { ignoreUnknownKeys = true }
        val snapshot = json.decodeFromString<WorkspaceSnapshot>(
            """
            {
              "version": 1,
              "bots": [
                {"id": "b_ds", "platformId": "ds-bot", "name": "DSH", "activeAccountId": "a_ds"},
                {"id": "b_today", "platformId": "today", "name": "Today", "activeAccountId": "a_today"},
                {"id": "b_gem", "platformId": "gemini", "name": "Gemini", "activeAccountId": "a_gem"},
                {"id": "b_gemw", "platformId": "gemini-web", "name": "Gemini Web", "activeAccountId": "a_gemw"}
              ],
              "accounts": {},
              "messages": {},
              "approvals": {}
            }
            """.trimIndent()
        )
        assertEquals(
            listOf(PlatformId.DS_BOT, PlatformId.TODAY, PlatformId.GEMINI, PlatformId.GEMINI_WEB),
            snapshot.bots.map { it.platformId }
        )
        assertEquals("", PlatformId.DS_BOT.defaultHomeUrl)
        assertEquals("https://today.ai", PlatformId.TODAY.defaultHomeUrl)
        assertEquals("https://gemini.google.com", PlatformId.GEMINI_WEB.defaultHomeUrl)
        // These wire IDs come from desktop snapshots or standalone web login, not the add-bot picker.
        assertEquals(
            listOf(PlatformId.ANTIGRAVITY, PlatformId.META_MUSE, PlatformId.GROK, PlatformId.DOT, PlatformId.HARK, PlatformId.CUE, PlatformId.HERMES),
            PlatformId.pickerOrder
        )
    }

    @Test
    fun decodesOrcaBotAccountAndRoomMember() {
        val json = Json { ignoreUnknownKeys = true }
        val decoded = json.decodeFromString<WorkspaceSnapshot>(
            """
            {
              "version": 1,
              "bots": [{
                "id": "bot_orca",
                "platformId": "orca",
                "name": "Orcy",
                "activeAccountId": "acc_orca",
                "activeSessionId": "home"
              }],
              "accounts": {
                "acc_orca": {
                  "id": "acc_orca",
                  "platformId": "orca",
                  "displayName": "Orcy",
                  "handle": "mini",
                  "status": "online"
                }
              },
              "rooms": [{
                "id": "room_orca",
                "title": "Orca 评审",
                "members": [
                  {"botId": "bot_orca", "name": "Orcy", "platformId": "orca", "role": "member", "state": "idle"}
                ]
              }]
            }
            """.trimIndent()
        )
        assertEquals(PlatformId.ORCA, decoded.bots.first().platformId)
        assertEquals("Orca", decoded.bots.first().platformId.displayName)
        assertEquals(PlatformId.ORCA, decoded.accounts["acc_orca"]?.platformId)
        assertEquals(PlatformId.ORCA, decoded.rooms.first().members.first().platform)
        // Orca is desktop-configured; the phone must not offer standalone creation.
        assertEquals(false, PlatformId.pickerOrder.contains(PlatformId.ORCA))
    }

    @Test
    fun desktopSnapshotReconcilesOptimisticRoomSendById() {
        val pending = SyncedRoomMessage("room-client-1", "User", text = "Draft", delivery = "sending", isLocalRelayMessage = true)
        val current = WorkspaceSnapshot(rooms = listOf(SyncedRoom("room_1", "评审", messages = listOf(pending))))
        val incoming = WorkspaceSnapshot(rooms = listOf(SyncedRoom("room_1", "评审")))
        assertEquals(listOf(pending), incoming.carryingLocalRelayMessages(current).rooms.first().messages)
        assertEquals(emptyList<SyncedRoomMessage>(), incoming.withoutLocalRelayMessages().rooms.first().messages)
    }

    @Test
    fun roomMentionAutocompleteMatchesAndInsertsMember() {
        val members = listOf(
            SyncedRoomMember("b1", "Grok 研究员", platformId = "grok", role = "coordinator"),
            SyncedRoomMember("b2", "Muse 审阅", platformId = "meta-muse")
        )
        assertNull(RoomMentionAutocomplete.activeQuery("email@example.com"))
        assertNull(RoomMentionAutocomplete.activeQuery("你好 @Grok 研究员 请"))
        assertEquals("", RoomMentionAutocomplete.activeQuery("请 @"))
        assertEquals("gr", RoomMentionAutocomplete.activeQuery("请 @gr"))
        assertEquals(listOf("b1"), RoomMentionAutocomplete.matchingMembers("gr", members).map { it.botId })
        assertEquals("请 @Grok 研究员 ", RoomMentionAutocomplete.insertMention(members[0], "请 @gr"))
    }

    @Test
    fun decodesRoomCreateCapabilitiesAndToleratesLegacyPayloads() {
        val json = Json { ignoreUnknownKeys = true }
        val legacyPair = json.decodeFromString<PairApiResponse>(
            """{"ok":true,"deviceId":"and_1","deviceToken":"tok","hostName":"Old Mac"}"""
        )
        assertNull(legacyPair.capabilities)
        val updatedPair = json.decodeFromString<PairApiResponse>(
            """{"ok":true,"deviceId":"and_1","deviceToken":"tok","capabilities":["room-create-v1"]}"""
        )
        assertEquals(listOf("room-create-v1"), updatedPair.capabilities)

        val legacyWs = json.decodeFromString<MobileWsEnvelope>("""{"type":"snapshot"}""")
        assertNull(legacyWs.capabilities)
        val updatedWs = json.decodeFromString<MobileWsEnvelope>(
            """{"type":"snapshot","capabilities":["room-create-v1"]}"""
        )
        assertEquals(listOf("room-create-v1"), updatedWs.capabilities)

        val legacyDesktop = json.decodeFromString<PairedDesktopInfo>(
            """{"deviceId":"and_1","deviceToken":"tok","hostName":"Mac","activeHost":"127.0.0.1","candidateHosts":["127.0.0.1"],"port":19472,"fingerprint":"AA","pairedAtMs":1.0}"""
        )
        assertNull(legacyDesktop.serverCapabilities)

        val error = json.decodeFromString<CreateRoomApiResponse>(
            """{"ok":false,"code":"bot_offline","message":"Muse is not connected on the desktop"}"""
        )
        assertFalse(error.ok)
        assertNull(error.roomId)
        assertEquals("bot_offline", error.code)
    }

    @Test
    fun roomEligibilityAndValidationFollowDesktopRules() {
        // Mirrors desktop supportsCollabRooms: Orca and Today are 1-1 only.
        PlatformId.entries.forEach { platform ->
            assertEquals(
                platform != PlatformId.ORCA && platform != PlatformId.TODAY,
                platform.supportsCollabRooms
            )
        }
        // Matches desktop MOBILE_ROOM_MAX_MEMBERS.
        assertEquals(6, CreateRoomRequest.MAX_MEMBERS)

        val snapshot = WorkspaceSnapshot(
            bots = listOf(
                SyncedBot("bot_grok", PlatformId.GROK, "Grok", activeAccountId = "acc_grok"),
                SyncedBot("bot_muse", PlatformId.META_MUSE, "Muse", activeAccountId = "acc_muse"),
                SyncedBot("bot_orca", PlatformId.ORCA, "Orcy", activeAccountId = "acc_orca"),
                SyncedBot("bot_today", PlatformId.TODAY, "Today", activeAccountId = "acc_today"),
                SyncedBot("bot_hark", PlatformId.HARK, "Hark Offline", activeAccountId = "acc_hark"),
                SyncedBot("bot_and_local", PlatformId.GROK, "Local Web", activeAccountId = "acc_grok", standaloneUrl = "https://grok.com")
            ),
            accounts = mapOf(
                "acc_grok" to SyncedAccount("acc_grok", PlatformId.GROK, status = ConnectionStatus.ONLINE),
                "acc_muse" to SyncedAccount("acc_muse", PlatformId.META_MUSE, status = ConnectionStatus.BUSY),
                "acc_orca" to SyncedAccount("acc_orca", PlatformId.ORCA, status = ConnectionStatus.ONLINE),
                "acc_today" to SyncedAccount("acc_today", PlatformId.TODAY, status = ConnectionStatus.ONLINE),
                "acc_hark" to SyncedAccount("acc_hark", PlatformId.HARK, status = ConnectionStatus.OFFLINE)
            )
        )
        val connectedState = BotArkUiState(
            snapshot = snapshot,
            connectionState = BridgeConnectionState.Connected("Mac", "127.0.0.1"),
            desktopCapabilities = setOf(MOBILE_CAP_ROOM_CREATE)
        )
        assertTrue(connectedState.canCreateRooms)
        assertEquals(listOf("bot_grok", "bot_muse"), connectedState.eligibleRoomBots.map { it.id })
        assertFalse(connectedState.copy(desktopCapabilities = emptySet()).canCreateRooms)
        assertFalse(
            connectedState.copy(connectionState = BridgeConnectionState.Offline("Mac")).canCreateRooms
        )

        val hermesBot = SyncedBot("bot_hermes", PlatformId.HERMES, "Phone Hermes", activeAccountId = "acc_hermes")
        val withDirectCred = connectedState.copy(
            snapshot = snapshot.copy(bots = listOf(hermesBot)),
            directHermesCredentials = listOf(DirectHermesCredential(accountId = "acc_hermes", baseUrl = "http://127.0.0.1:8642"))
        )
        assertTrue(withDirectCred.eligibleRoomBots.isEmpty())

        assertNotNull(BotArkUiState.validateRoomCreation("", "", listOf("b1"), 8))
        assertNotNull(BotArkUiState.validateRoomCreation("", "", listOf("b1", "b2", "b3", "b4", "b5", "b6", "b7"), 8))
        assertNull(BotArkUiState.validateRoomCreation("", "", listOf("b1", "b2", "b3", "b4", "b5", "b6"), 8))
        assertNotNull(BotArkUiState.validateRoomCreation("", "", listOf("b1", "b1"), 8))
        assertNotNull(BotArkUiState.validateRoomCreation("a".repeat(121), "", listOf("b1", "b2"), 8))
        assertNotNull(BotArkUiState.validateRoomCreation("", "g".repeat(8001), listOf("b1", "b2"), 8))
        assertNotNull(BotArkUiState.validateRoomCreation("", "", listOf("b1", "b2"), 0))
        assertNotNull(BotArkUiState.validateRoomCreation("", "", listOf("b1", "b2"), 25))
        assertNull(BotArkUiState.validateRoomCreation("评审", "开始", listOf("b1", "b2"), 8))
    }

    @Test
    fun roomCreateRequestTrackerReusesIdAcrossRetriesAndRotatesOnFormChange() {
        val tracker = RoomCreateRequestTracker()
        val members = mutableListOf("b1", "b2")
        val first = tracker.clientRequestId("  评审  ", "  开始  ", members, CreateRoomRequest.MODE_AUTO, 8)
        assertTrue(first.startsWith("and_roomcreate_"))

        members[0] = "mutated"
        assertEquals(
            first,
            tracker.clientRequestId("评审", "开始", listOf("b1", "b2"), CreateRoomRequest.MODE_AUTO, 8)
        )
        assertNotEquals(
            first,
            tracker.clientRequestId("新标题", "开始", listOf("b1", "b2"), CreateRoomRequest.MODE_AUTO, 8)
        )
        assertNotEquals(
            first,
            tracker.clientRequestId("评审", "新目标", listOf("b1", "b2"), CreateRoomRequest.MODE_AUTO, 8)
        )
        assertNotEquals(
            first,
            tracker.clientRequestId("评审", "开始", listOf("b2", "b1"), CreateRoomRequest.MODE_AUTO, 8)
        )
        assertNotEquals(
            first,
            tracker.clientRequestId("评审", "开始", listOf("b1", "b2"), CreateRoomRequest.MODE_MANUAL, 8)
        )
        assertNotEquals(
            first,
            tracker.clientRequestId("评审", "开始", listOf("b1", "b2"), CreateRoomRequest.MODE_AUTO, 6)
        )
        assertEquals(
            first,
            tracker.clientRequestId("评审", "开始", listOf("b1", "b2"), CreateRoomRequest.MODE_AUTO, 8)
        )

        val reopenedSheet = RoomCreateRequestTracker()
        assertNotEquals(
            first,
            reopenedSheet.clientRequestId("评审", "开始", listOf("b1", "b2"), CreateRoomRequest.MODE_AUTO, 8)
        )
    }

    @Test
    fun decisionsCapabilityDecodesUnifiedDecisionsAndToleratesLegacySnapshots() {
        val json = Json { ignoreUnknownKeys = true }
        val legacyRaw = """
            {"version":1,"updatedAtMs":1,"hostName":"Mac","approvals":{"acc_1":[{"id":"a1","title":"Allow?"}]}}
        """.trimIndent()
        val legacy = json.decodeFromString<WorkspaceSnapshot>(legacyRaw)
        assertNull(legacy.decisions)
        assertNull(legacy.approvals["acc_1"]?.first()?.decisionOptionDetails)

        val decisionsRaw = """
            {
              "version": 1,
              "updatedAtMs": 100,
              "hostName": "Mac",
              "approvals": {
                "acc_m1": [{
                  "id": "appr_1", "status": "pending", "title": "Share?",
                  "hasExplicitTitle": true, "createdAt": 90,
                  "decisionOptionDetails": [{"kind": "allow_always", "scope": "destination_domain"}]
                }]
              },
              "decisions": [
                {
                  "id": "muse-sentinel:acc_m1:appr_1", "source": "muse-sentinel",
                  "botId": "bot_m1", "accountId": "acc_m1", "platformId": "meta-muse",
                  "title": "Share?", "createdAt": 90, "expiresAt": 9999999999999, "status": "pending",
                  "options": [
                    {"id": "allow_always:destination_domain", "label": "Always allow this site", "style": "primary", "decision": "allow_always", "scope": "destination_domain"},
                    {"id": "deny", "label": "Deny", "style": "danger", "decision": "deny"}
                  ]
                },
                {
                  "id": "internal:future:1", "source": "internal", "accountId": "", "platformId": "future-platform",
                  "title": "Confirm?", "createdAt": 10, "expiresAt": 1, "status": "pending", "options": []
                }
              ]
            }
        """.trimIndent()
        val decoded = json.decodeFromString<WorkspaceSnapshot>(decisionsRaw)
        assertEquals(2, decoded.decisions?.size)
        val first = decoded.decisions!!.first()
        assertTrue(first.isPending(nowMs = 100.0))
        assertEquals(PlatformId.META_MUSE, first.platform)
        assertEquals("Muse Sentinel", first.sourceBadge)
        assertEquals("destination_domain", first.options[0].scope)
        val second = decoded.decisions!!.last()
        assertNull(second.platform)
        assertFalse(second.isPending(nowMs = 100.0))
        assertEquals("destination_domain", decoded.approvals["acc_m1"]?.first()?.decisionOptionDetails?.first()?.scope)

        val ws = json.decodeFromString<MobileWsEnvelope>(
            """{"type":"decisions","decisions":[{"id":"hermes:acc_h:1","source":"hermes","accountId":"acc_h","platformId":"hermes","title":"Run?","createdAt":1,"status":"pending"}]}"""
        )
        assertEquals("hermes:acc_h:1", ws.decisions?.first()?.id)
    }

    @Test
    fun decisionRequestTrackerReusesIdAcrossRetriesAndGatesUiStateByCapability() {
        val tracker = DecisionRequestTracker()
        val first = tracker.clientRequestId("d1", "allow_once")
        assertTrue(first.startsWith("and_decide_"))
        assertEquals(first, tracker.clientRequestId("d1", "allow_once"))
        assertNotEquals(first, tracker.clientRequestId("d1", "deny"))
        assertNotEquals(first, tracker.clientRequestId("d2", "allow_once"))
        tracker.clear("d1")
        assertNotEquals(first, tracker.clientRequestId("d1", "allow_once"))

        val expired = jsonError("decision_expired")
        assertEquals("decision_expired", expired.code)
        assertFalse(expired.ok)

        val now = System.currentTimeMillis().toDouble()
        val snap = WorkspaceSnapshot(
            approvals = mapOf("acc_h" to listOf(SyncedApproval(id = "a1", title = "Legacy approval"))),
            decisions = listOf(
                SyncedDecision(
                    id = "hermes:acc_h:a1", source = "hermes", accountId = "acc_h", platformId = "hermes",
                    title = "Run?", createdAt = now - 1000, status = "pending",
                    options = listOf(SyncedDecisionOption(id = "allow_once", label = "Allow once", style = "primary"))
                ),
                SyncedDecision(
                    id = "hermes:acc_h:old", source = "hermes", accountId = "acc_h", platformId = "hermes",
                    title = "Old", createdAt = now - 2000, expiresAt = now - 10, status = "pending"
                )
            )
        )
        val legacyDesktopState = BotArkUiState(
            snapshot = snap,
            connectionState = BridgeConnectionState.Connected("Mac", "127.0.0.1"),
            desktopCapabilities = setOf(MOBILE_CAP_ROOM_CREATE)
        )
        assertFalse(legacyDesktopState.supportsDecisionInbox)
        assertEquals(1, legacyDesktopState.inboxBadgeCount)

        val decisionsState = legacyDesktopState.copy(
            desktopCapabilities = setOf(MOBILE_CAP_ROOM_CREATE, MOBILE_CAP_DECISIONS)
        )
        assertTrue(decisionsState.supportsDecisionInbox)
        assertEquals(listOf("hermes:acc_h:a1"), decisionsState.pendingDecisions.map { it.id })
        assertEquals(1, decisionsState.inboxBadgeCount)
    }

    @Test
    fun standalonePendingApprovalsExcludeDesktopDecisionsWhenDirectCredentialsSynced() {
        val snapshot = WorkspaceSnapshot(
            approvals = mapOf(
                "acc_desktop_hermes" to listOf(SyncedApproval(id = "req_shared", status = "pending", title = "Shared desktop approval")),
                "acc_and_hermes_local" to listOf(SyncedApproval(id = "req_local", status = "pending", title = "Phone-local approval"))
            ),
            decisions = listOf(
                SyncedDecision(
                    id = "hermes:acc_desktop_hermes:req_shared", source = "hermes",
                    accountId = "acc_desktop_hermes", platformId = "hermes", approvalId = "req_shared",
                    title = "Shared desktop approval", createdAt = 1.0, status = "pending",
                    options = listOf(SyncedDecisionOption(id = "allow_once", label = "Allow once"))
                )
            )
        )
        val state = BotArkUiState(
            snapshot = snapshot,
            directHermesCredentials = listOf(
                DirectHermesCredential(accountId = "acc_desktop_hermes", baseUrl = "http://127.0.0.1:8642"),
                DirectHermesCredential(accountId = "acc_and_hermes_local", baseUrl = "http://127.0.0.1:8643")
            ),
            connectionState = BridgeConnectionState.Connected("Mac", "127.0.0.1"),
            desktopCapabilities = setOf(MOBILE_CAP_DECISIONS)
        )
        assertEquals(listOf("hermes:acc_desktop_hermes:req_shared"), state.pendingDecisions.map { it.id })
        assertEquals(listOf("acc_and_hermes_local::req_local"), state.standalonePendingApprovals.map { it.id })
        assertEquals(2, state.inboxBadgeCount)
    }

    private fun jsonError(code: String): DecideDecisionApiResponse =
        Json { ignoreUnknownKeys = true }.decodeFromString("""{"ok":false,"code":"$code","message":"err"}""")
}
