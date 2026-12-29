package app.qotion.core

import java.io.File
import java.security.MessageDigest

/**
 * What the app keeps on the phone for one person: the last answers of the server, page bodies with edits still to send, and
 * writes made while offline. Everything goes when they sign out.
 */
class LocalStore(private val folder: File) {
    private val answers = File(folder, "answers").apply { mkdirs() }
    private val docs = File(folder, "pages").apply { mkdirs() }
    private val outbox = File(folder, "outbox.json")

    private fun answer(key: String) = File(answers, MessageDigest.getInstance("SHA-256").digest(key.toByteArray()).joinToString("") { "%02x".format(it) })

    /** Replaces the file in one step, so a crash leaves the old or the new content. */
    private fun write(file: File, bytes: ByteArray) {
        val next = File(file.path + ".new")
        next.writeBytes(bytes)
        if (!next.renameTo(file)) next.delete()
    }

    fun read(key: String): String? = runCatching { answer(key).readText() }.getOrNull()
    fun keep(key: String, text: String) { runCatching { write(answer(key), text.toByteArray()) } }
    fun drop(key: String) { answer(key).delete() }

    fun page(id: String): ByteArray? = runCatching { File(docs, id).readBytes() }.getOrNull()
    /** [unsent] marks a page with edits the server has not confirmed. */
    fun keepPage(id: String, content: ByteArray, unsent: Boolean) {
        runCatching {
            // The mark first: a page wrongly marked is only sent again, but an unmarked one would never be.
            if (unsent) File(docs, "$id.unsent").createNewFile()
            write(File(docs, id), content)
            if (!unsent) File(docs, "$id.unsent").delete()
        }
    }
    fun dropPage(id: String) { File(docs, id).delete(); File(docs, "$id.unsent").delete() }
    fun unsentPages(): List<String> = docs.list().orEmpty().filter { it.endsWith(".unsent") }.map { it.removeSuffix(".unsent") }

    fun outbox(): String? = runCatching { outbox.readText() }.getOrNull()
    fun keepOutbox(text: String) = write(outbox, text.toByteArray())

    fun clear() { folder.deleteRecursively() }
}
