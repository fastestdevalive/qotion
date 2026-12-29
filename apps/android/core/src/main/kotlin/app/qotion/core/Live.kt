package app.qotion.core

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import kotlin.math.min
import kotlin.random.Random

/** The workspace's news from the server: what others changed, and new notifications. */
class Live(private val api: Api, private val workspaceId: String, private val listener: Listener) {
    interface Listener {
        fun onEvent(name: String, event: JsonObject)
        fun onNotice(name: String, notice: JsonObject)
        /** Events may have been missed: read again what is on screen. */
        fun onRefresh()
        fun onConnected(connected: Boolean)
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO.limitedParallelism(1))
    private var socket: WebSocket? = null
    private var seq: Double? = null
    private var epoch: String? = null
    private var attempt = 0
    private var ended = false

    fun start() {
        scope.launch { connect() }
        scope.launch {
            while (isActive) {
                delay(25_000)
                socket?.send("""{"type":"ping"}""")
            }
        }
    }

    /** Tries now instead of waiting for the next try, for when the app comes back to the front. */
    fun wake() {
        scope.launch {
            attempt = 0
            if (socket == null && !ended) connect()
        }
    }

    private fun connect() {
        if (socket != null || ended) return
        val url = api.server.resolve("/ws").newBuilder().addQueryParameter("account", api.account.index.toString()).addQueryParameter("user", api.userId).build()
        socket = api.server.http.newWebSocket(Request.Builder().url(url).build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) = on(webSocket) { hello() }
            override fun onMessage(webSocket: WebSocket, text: String) = on(webSocket) { receive(text) }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(1000, null) }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = on(webSocket) { lost(code) }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = on(webSocket) { lost(0) }
        })
    }

    private fun on(from: WebSocket, work: () -> Unit) { scope.launch { if (from === socket) work() } }

    private fun hello() {
        socket?.send(jsonOf("type" to js("hello"), "protocol" to js(1.0), "workspaceId" to js(workspaceId), "since" to (seq?.let { js(it) } ?: JsonNull), "epoch" to (epoch?.let { js(it) } ?: JsonNull)).toString())
    }

    private fun receive(text: String) {
        val message = runCatching { AppJson.parseToJsonElement(text) }.getOrNull().obj ?: return
        when (message["type"].str) {
            "caught_up" -> {
                val first = seq == null
                seq = message["seq"].num
                epoch = message["epoch"].str
                attempt = 0
                listener.onConnected(true)
                if (first) listener.onRefresh()
            }
            "event" -> {
                val at = message["seq"].num ?: return
                val known = seq
                if (known != null && at <= known) return
                // A gap means a missed event: ask the server for everything after the last one seen.
                if (known != null && message["prev"].num != known) return hello()
                seq = at
                listener.onEvent(message["event"].str.orEmpty(), message)
            }
            "notice" -> listener.onNotice(message["notice"].str.orEmpty(), message)
            "reset" -> {
                seq = null
                epoch = null
                hello()
            }
            "upgrade_required" -> ended = true
        }
    }

    private fun lost(code: Int) {
        socket = null
        listener.onConnected(false)
        // 4403: no access any more. 4426: this app is too old for live news; it still works by reading again.
        if (code == 4403 || code == 4426) ended = true
        if (ended) return
        val wait = min(30_000.0, 1000.0 * (1 shl min(attempt++, 5))) * (0.5 + Random.nextDouble() / 2)
        scope.launch {
            delay(wait.toLong())
            connect()
        }
    }

    fun close() {
        scope.launch {
            ended = true
            socket?.close(1000, null)
            socket = null
            scope.cancel()
        }
    }
}
