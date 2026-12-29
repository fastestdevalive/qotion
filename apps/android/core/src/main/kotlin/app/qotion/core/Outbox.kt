package app.qotion.core

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import java.util.UUID

/**
 * Changes to rows and pages on their way to the server, in order. The screen shows them at once, laid over what the server
 * said. Without a connection they wait here, also when the app is closed.
 */
class Outbox(private val scope: CoroutineScope, private val local: LocalStore?, private val send: suspend (Change) -> Unit, private val refused: (Change, ApiException) -> Unit) {
    /** New values for a row ([collectionId] set) or new page settings. */
    @Serializable data class Change(val id: String, val targetId: String, val collectionId: String? = null, val values: Map<String, JsonElement>)

    private val flow = MutableStateFlow(local?.outbox()?.let { runCatching { AppJson.decodeFromString<List<Change>>(it) }.getOrNull() }.orEmpty())
    val changes: StateFlow<List<Change>> = flow.asStateFlow()
    private val wakeUp = Channel<Unit>(Channel.CONFLATED)
    @Volatile private var sending: String? = null

    init {
        scope.launch(Dispatchers.IO) {
            wakeUp.trySend(Unit)
            for (signal in wakeUp) drain()
        }
    }

    fun add(targetId: String, collectionId: String?, values: Map<String, JsonElement>) {
        flow.update { list ->
            val last = list.lastOrNull()
            // Typing makes many small changes; the ones not sent yet go as one.
            if (last != null && last.id != sending && last.targetId == targetId && last.collectionId == collectionId) list.dropLast(1) + last.copy(values = last.values + values)
            else list + Change(UUID.randomUUID().toString(), targetId, collectionId, values)
        }
        save()
        wakeUp.trySend(Unit)
    }

    fun retry() { wakeUp.trySend(Unit) }

    private fun save() { local?.keepOutbox(AppJson.encodeToString(flow.value)) }

    private suspend fun drain() {
        while (true) {
            val next = flow.value.firstOrNull() ?: return
            sending = next.id
            val current = flow.value.first()
            try {
                send(current)
            } catch (e: ApiException) {
                sending = null
                if (e.offline || e.status == 429 || e.status >= 500) return
                done(current)
                refused(current, e)
                continue
            }
            done(current)
        }
    }

    private fun done(change: Change) {
        flow.update { list -> list.filter { it.id != change.id } }
        sending = null
        save()
    }
}
