package app.qotion.core

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import uniffi.qotion_doc.Block
import uniffi.qotion_doc.PageDoc
import uniffi.qotion_doc.Peer
import uniffi.qotion_doc.SyncEvent

/** The version of the page format this app writes. */
const val EDITOR_SCHEMA = 5

data class PageState(
    val blocks: List<Block> = emptyList(),
    /** There is something to show: the page came from the server or from this phone. */
    val ready: Boolean = false,
    /** The server's whole page is here, so edits cannot collide with a page still on its way. */
    val synced: Boolean = false,
    val connected: Boolean = false,
    val readOnly: Boolean = true,
    /** Why the page is closed or takes no edits: `permission`, `trashed`, `editor-outdated`, `too-large`. */
    val reason: String? = null,
    /** Edits still on their way to the server. */
    val unsent: Boolean = false,
    val peers: List<Peer> = emptyList(),
    val canUndo: Boolean = false,
    val canRedo: Boolean = false,
    /** Goes up with every change that did not come from this phone's keyboard. */
    val revision: Int = 0,
)

/**
 * One open page body. It shows the copy on this phone at once, then keeps it in step with everyone else over the server's live
 * connection, and saves on the phone what the server has not confirmed yet.
 */
class PageSession(
    private val api: Api,
    val pageId: String,
    private val local: LocalStore?,
    private val editable: Boolean = true,
    dispatcher: CoroutineDispatcher = Dispatchers.IO.limitedParallelism(1),
) {
    private val saved = local?.page(pageId)
    val doc: PageDoc = runCatching { PageDoc(pageId, saved) }.getOrElse { PageDoc(pageId, null) }
    private val scope = CoroutineScope(SupervisorJob() + dispatcher)
    private val flow = MutableStateFlow(
        PageState(blocks = doc.blocks(), ready = saved != null && doc.blocks().isNotEmpty(), readOnly = !editable, unsent = local?.unsentPages()?.contains(pageId) == true),
    )
    val state: StateFlow<PageState> = flow.asStateFlow()
    @Volatile private var socket: WebSocket? = null
    private var refused = false
    private var saving: Job? = null

    init {
        doc.setUser(api.userId, api.account.name, colorOf(api.userId))
        scope.launch {
            while (isActive) {
                doc.heartbeat()?.let(::sendNow)
                delay(15_000)
            }
        }
    }

    fun open() {
        scope.launch { if (socket == null && !refused) connect() }
    }

    private fun connect() {
        val account = api.account
        val url = api.server.resolve("/collab").newBuilder()
            .addQueryParameter("account", account.index.toString())
            .addQueryParameter("user", account.userId)
            .addQueryParameter("editorSchemaVersion", EDITOR_SCHEMA.toString())
            .build()
        socket = api.server.http.newWebSocket(Request.Builder().url(url).build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) = on(webSocket) { doc.connect().forEach(::sendNow) }
            override fun onMessage(webSocket: WebSocket, bytes: ByteString) = on(webSocket) { receive(bytes.toByteArray()) }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(1000, null) }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = on(webSocket) { lost() }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = on(webSocket) { lost() }
        })
    }

    /** Runs in order with everything else about this page; messages of an older connection are ignored. */
    private fun on(from: WebSocket, work: () -> Unit) { scope.launch { if (from === socket) work() } }

    private fun lost() {
        socket = null
        doc.disconnected()
        flow.update { it.copy(connected = false, synced = false, peers = emptyList()) }
        if (!refused) scope.launch {
            delay(2_000)
            if (socket == null) connect()
        }
    }

    private fun sendNow(frame: ByteArray) { socket?.send(frame.toByteString()) }

    private fun receive(message: ByteArray) {
        val got = doc.receive(message)
        got.replies.forEach(::sendNow)
        for (event in got.events) when (event) {
            is SyncEvent.Opened -> flow.update { it.copy(connected = true, readOnly = event.readOnly || !editable, reason = null) }
            is SyncEvent.Denied -> {
                refused = true
                flow.update { it.copy(readOnly = true, reason = event.reason.ifEmpty { "permission" }) }
            }
            SyncEvent.Synced -> {
                changed()
                flow.update { it.copy(ready = true, synced = true) }
                flush()
            }
            SyncEvent.Changed -> changed()
            is SyncEvent.Saved -> if (event.pending == 0u) {
                flow.update { it.copy(unsent = false) }
                saveSoon()
            }
            is SyncEvent.Stateless -> {
                val note = runCatching { AppJson.parseToJsonElement(event.payload) }.getOrNull().obj
                when (note?.get("type").str) {
                    "read-only" -> flow.update { it.copy(readOnly = true, reason = note?.get("reason").str) }
                    "writable" -> flow.update { it.copy(readOnly = !editable, reason = null) }
                }
            }
            SyncEvent.PeersChanged -> flow.update { it.copy(peers = doc.peers().filter { p -> p.userId != api.userId }) }
            is SyncEvent.Closed -> socket?.close(1000, null)
        }
    }

    private fun changed() {
        flow.update { it.copy(blocks = doc.blocks(), canUndo = doc.canUndo(), canRedo = doc.canRedo(), revision = it.revision + 1) }
        saveSoon()
    }

    /** Whether typing works now. A page never seen before must arrive once before it can be changed. */
    val canEdit: Boolean get() = state.value.let { it.ready && !it.readOnly }

    /**
     * Changes the page. The change is on screen when this returns, and goes to the server right after.
     * Call it from the screen's thread.
     */
    fun <T> edit(change: PageDoc.() -> T): T {
        val result = doc.change()
        flow.update { it.copy(blocks = doc.blocks(), canUndo = doc.canUndo(), canRedo = doc.canRedo(), unsent = true) }
        scope.launch { flush() }
        return result
    }

    private fun flush() {
        if (socket != null && state.value.connected) doc.takeOutgoing().forEach(::sendNow)
        saveSoon()
    }

    private fun save() { local?.keepPage(pageId, doc.save(), state.value.unsent) }

    private fun saveSoon() {
        if (saving?.isActive == true) return
        saving = scope.launch(start = CoroutineStart.DEFAULT) {
            delay(400)
            saving = null
            save()
        }
    }

    /** Leaves the page. Edits still to send stay on the phone; [Unsent pages][LocalStore.unsentPages] go out later. */
    fun close() {
        scope.launch {
            withContext(NonCancellable) {
                if (state.value.ready) save()
                val last = socket
                socket = null
                last?.close(1000, null)
            }
            scope.cancel()
        }
    }

    companion object {
        private val COLORS = listOf("#d9730d", "#cb912f", "#448361", "#337ea9", "#9065b0", "#c14c8a", "#d44c47")
        /** The same person always has the same caret colour. */
        fun colorOf(userId: String): String = COLORS[Math.floorMod(userId.hashCode(), COLORS.size)]
    }
}
