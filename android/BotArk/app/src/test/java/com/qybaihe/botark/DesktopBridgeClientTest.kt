package com.qybaihe.botark

import com.qybaihe.botark.model.CreateRoomRequest
import com.qybaihe.botark.model.MobileOutboundAttachment
import com.qybaihe.botark.model.PairedDesktopInfo
import com.qybaihe.botark.model.PlatformId
import com.qybaihe.botark.service.DesktopBridgeClient
import com.qybaihe.botark.service.DesktopBridgeException
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.assertThrows
import org.junit.Test

class DesktopBridgeClientTest {
    @Test
    fun advertisesOrcaPlatformAndRoomCreateCapabilities() {
        // The desktop only syncs Orca entries and advertises room creation / decisions to capable clients.
        val expectedCaps = "caps=orca-platform-v1,room-create-v1,decisions-v1"
        assertEquals(expectedCaps, DesktopBridgeClient.CAPS_QUERY)
        val bridge = bridgeResponding { 200 }
        assertEquals(
            "http://127.0.0.1:19472/api/mobile/v1/pair?$expectedCaps",
            bridge.pairUrl("127.0.0.1", 19472)
        )
        assertEquals(
            "http://127.0.0.1:19472/api/mobile/v1/snapshot?$expectedCaps",
            bridge.snapshotUrl(desktop)
        )
        assertEquals(
            "ws://127.0.0.1:19472/api/mobile/v1/ws?token=test-token&$expectedCaps",
            bridge.webSocketUrl(desktop)
        )
        assertEquals(
            "http://127.0.0.1:19472/api/mobile/v1/rooms",
            bridge.createRoomUrl(desktop)
        )
        assertEquals(
            "http://127.0.0.1:19472/api/mobile/v1/decisions/hermes:acc_1:req%2F1/decide",
            bridge.decisionUrl(desktop, "hermes:acc_1:req/1")
        )
        // The scheme is never guessed from the port number: even 443/8443
        // stay plain http/ws until pairing carries an explicit scheme.
        assertEquals(
            "http://127.0.0.1:443/api/mobile/v1/pair?$expectedCaps",
            bridge.pairUrl("127.0.0.1", 443)
        )
        assertTrue(
            bridge.webSocketUrl(desktop.copy(port = 8443))
                .startsWith("ws://127.0.0.1:8443/")
        )
    }

    private val commands = mutableListOf<Request>()
    private val desktop = PairedDesktopInfo(
        deviceId = "test-device",
        deviceToken = "test-token",
        hostName = "Test Desktop",
        activeHost = "127.0.0.1",
        candidateHosts = listOf("127.0.0.1"),
        port = 19472,
        fingerprint = "00000000",
        pairedAtMs = 0.0
    )
    @Test
    fun postsCommandsToDesktopRoutesWithEncodedIds() {
        val send = "/api/mobile/v1/bots/bot%2Fone/send"
        val stop = "/api/mobile/v1/bots/bot%2Fone/stop"
        val newSession = "/api/mobile/v1/bots/bot%2Fone/new-session"
        val approve = "/api/mobile/v1/approvals/account%2Fone/request%23two"
        val paths = listOf(send, stop, newSession, approve)
        val bridge = bridgeResponding { request -> if (request.url.encodedPath in paths) 200 else 404 }

        runBlocking {
            bridge.sendMessage(desktop, "bot/one", "Hello", "client-1")
            bridge.stopGeneration(desktop, "bot/one")
            bridge.startNewSession(desktop, "bot/one")
            bridge.decideApproval(desktop, "account/one", PlatformId.HERMES, "request#two", "allow_once")
        }

        assertEquals(paths, commands.map { it.url.encodedPath })
        assertTrue(commands.all { it.method == "POST" && it.header("Authorization") == "Bearer test-token" })
        assertEquals(
            JsonObject(mapOf("text" to JsonPrimitive("Hello"), "clientMessageId" to JsonPrimitive("client-1"))),
            Json.parseToJsonElement(bodyOf(commands[0]))
        )
        assertTrue(bodyOf(commands[1]).isEmpty() && bodyOf(commands[2]).isEmpty())
        assertEquals(
            JsonObject(mapOf("platformId" to JsonPrimitive("hermes"), "decision" to JsonPrimitive("allow_once"))),
            Json.parseToJsonElement(bodyOf(commands[3]))
        )
    }

    @Test
    fun postsAttachmentsInSendMessageBody() {
        val bridge = bridgeResponding { 200 }
        val att = MobileOutboundAttachment(
            name = "dog.png",
            mimeType = "image/png",
            dataUrl = "data:image/png;base64,iVBORw0KGgo=",
            size = 9L
        )
        runBlocking {
            bridge.sendMessage(desktop, "bot_1", "", "client-att", listOf(att))
        }
        val parsed = Json.parseToJsonElement(bodyOf(commands[0])) as JsonObject
        assertEquals(JsonPrimitive(""), parsed["text"])
        assertEquals(JsonPrimitive("client-att"), parsed["clientMessageId"])
        val arr = parsed["attachments"] as JsonArray
        assertEquals(1, arr.size)
        val first = arr[0] as JsonObject
        assertEquals(JsonPrimitive("dog.png"), first["name"])
        assertEquals(JsonPrimitive("image/png"), first["mimeType"])
        assertEquals(JsonPrimitive("data:image/png;base64,iVBORw0KGgo="), first["dataUrl"])
    }

    @Test
    fun reportsRejectedStopAndNewSessionCommands() {
        val bridge = bridgeResponding { request -> if (request.url.encodedPath.endsWith("/stop")) 401 else 503 }

        val stopError = assertThrows(DesktopBridgeException::class.java) {
            runBlocking { bridge.stopGeneration(desktop, "bot") }
        }
        assertTrue(stopError.unauthorized)
        val sessionError = assertThrows(DesktopBridgeException::class.java) {
            runBlocking { bridge.startNewSession(desktop, "bot") }
        }
        assertTrue(sessionError.message.orEmpty().contains("HTTP 503"))
    }

    @Test
    fun postsCreateRoomRequestAndHandlesStructuredResponses() {
        val createdBridge = bridgeResponding(
            status = { request -> if (request.url.encodedPath == "/api/mobile/v1/rooms") 201 else 404 },
            responseBody = {
                """{"ok":true,"roomId":"room_new_1","room":{"id":"room_new_1","title":"发布互审","mode":"manual","turnLimit":6}}"""
            }
        )
        val created = runBlocking {
            createdBridge.createRoom(
                desktop,
                CreateRoomRequest(
                    memberIds = listOf("bot_grok", "bot_muse"),
                    clientRequestId = "and_roomcreate_1",
                    mode = "manual",
                    turnLimit = 6,
                    title = "发布互审",
                    goal = "请审阅发布方案"
                )
            )
        }
        assertEquals("room_new_1", created.roomId)
        assertEquals("发布互审", created.room?.title)
        val sent = commands.last()
        assertEquals("POST", sent.method)
        assertEquals("Bearer test-token", sent.header("Authorization"))
        assertEquals(
            JsonObject(
                mapOf(
                    "memberIds" to JsonArray(listOf(JsonPrimitive("bot_grok"), JsonPrimitive("bot_muse"))),
                    "clientRequestId" to JsonPrimitive("and_roomcreate_1"),
                    "mode" to JsonPrimitive("manual"),
                    "turnLimit" to JsonPrimitive(6),
                    "title" to JsonPrimitive("发布互审"),
                    "goal" to JsonPrimitive("请审阅发布方案")
                )
            ),
            Json.parseToJsonElement(bodyOf(sent))
        )

        val minimalBridge = bridgeResponding(
            status = { 201 },
            responseBody = { """{"ok":true,"roomId":"room_min"}""" }
        )
        runBlocking {
            minimalBridge.createRoom(
                desktop,
                CreateRoomRequest(
                    memberIds = listOf("bot_grok", "bot_muse"),
                    clientRequestId = "and_roomcreate_2",
                    mode = "auto",
                    turnLimit = 8
                )
            )
        }
        val minimalBody = Json.parseToJsonElement(bodyOf(commands.last())) as JsonObject
        assertTrue("title" !in minimalBody && "goal" !in minimalBody)

        val rejectedBridge = bridgeResponding(
            status = { 400 },
            responseBody = { """{"ok":false,"code":"ineligible_bot","message":"Orcy is not eligible"}""" }
        )
        val rejected = assertThrows(DesktopBridgeException::class.java) {
            runBlocking {
                rejectedBridge.createRoom(
                    desktop,
                    CreateRoomRequest(
                        memberIds = listOf("bot_orca", "bot_muse"),
                        clientRequestId = "and_roomcreate_3",
                        mode = "auto",
                        turnLimit = 8
                    )
                )
            }
        }
        assertEquals("Orcy is not eligible", rejected.message)

        val unauthorizedBridge = bridgeResponding(status = { 401 })
        val unauthorized = assertThrows(DesktopBridgeException::class.java) {
            runBlocking {
                unauthorizedBridge.createRoom(
                    desktop,
                    CreateRoomRequest(
                        memberIds = listOf("bot_grok", "bot_muse"),
                        clientRequestId = "and_roomcreate_4",
                        mode = "auto",
                        turnLimit = 8
                    )
                )
            }
        }
        assertTrue(unauthorized.unauthorized)
    }

    @Test
    fun postsDecisionOptionWithIdempotencyKeyAndHandlesStructuredErrors() {
        val path = "/api/mobile/v1/decisions/muse-sentinel:acc_m1:appr%2F1/decide"
        val okBridge = bridgeResponding(
            status = { if (it.url.encodedPath == path) 200 else 404 },
            responseBody = { """{"ok":true,"decisionId":"muse-sentinel:acc_m1:appr/1","optionId":"allow_always:destination_domain","status":"resolved"}""" }
        )
        val response = runBlocking {
            okBridge.decideDecision(desktop, "muse-sentinel:acc_m1:appr/1", "allow_always:destination_domain", "and_decide_1")
        }
        assertEquals(true, response.ok)
        assertEquals("resolved", response.status)
        val sent = commands.last()
        assertEquals("POST", sent.method)
        assertEquals("Bearer test-token", sent.header("Authorization"))
        assertEquals(
            JsonObject(
                mapOf(
                    "optionId" to JsonPrimitive("allow_always:destination_domain"),
                    "clientRequestId" to JsonPrimitive("and_decide_1")
                )
            ),
            Json.parseToJsonElement(bodyOf(sent))
        )

        val expiredBridge = bridgeResponding(
            status = { 410 },
            responseBody = { """{"ok":false,"code":"decision_expired","message":"This decision has expired"}""" }
        )
        val expired = assertThrows(DesktopBridgeException::class.java) {
            runBlocking { expiredBridge.decideDecision(desktop, "d1", "allow_once", "and_decide_2") }
        }
        assertEquals("This decision has expired", expired.message)

        val unauthorizedBridge = bridgeResponding(status = { 401 })
        val unauthorized = assertThrows(DesktopBridgeException::class.java) {
            runBlocking { unauthorizedBridge.decideDecision(desktop, "d1", "allow_once", "and_decide_3") }
        }
        assertTrue(unauthorized.unauthorized)
    }

    private fun bridgeResponding(
        responseBody: (Request) -> String = { "" },
        status: (Request) -> Int
    ) = DesktopBridgeClient(
        OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            commands.add(request)
            Response.Builder()
                .request(request)
                .protocol(Protocol.HTTP_1_1)
                .code(status(request))
                .message("Test response")
                .body(responseBody(request).toResponseBody())
                .build()
        }.build()
    )

    private fun bodyOf(request: Request): String = Buffer().use { buffer ->
        request.body?.writeTo(buffer)
        buffer.readUtf8()
    }
}
