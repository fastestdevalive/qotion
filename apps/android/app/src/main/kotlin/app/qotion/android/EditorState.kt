package app.qotion.android

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import app.qotion.core.PageSession
import app.qotion.core.WorkspaceStore
import uniffi.qotion_doc.Block
import uniffi.qotion_doc.Caret
import uniffi.qotion_doc.CellRef
import uniffi.qotion_doc.Embed
import uniffi.qotion_doc.PropValue
import uniffi.qotion_doc.Run
import uniffi.qotion_doc.Style
import uniffi.qotion_doc.StyleChange

val PLAIN = Style(false, false, false, false, false, null, null, null)
val TEXT_KINDS = setOf("paragraph", "heading", "bulletListItem", "numberedListItem", "checkListItem", "toggleListItem", "quote", "callout", "codeBlock")
const val MENTION = '\uFFFC'

val Block.text: String get() = runs.joinToString("") { it.text }
val Block.hasText: Boolean get() = kind in TEXT_KINDS
val Block.isToggle: Boolean get() = kind == "toggleListItem" || (kind == "heading" && props["isToggleable"] == "true")
val Block.level: Int get() = props["level"]?.toDoubleOrNull()?.toInt() ?: 1

/** Where the caret is: a block, and for a table the cell. */
data class Spot(val blockId: String, val cell: CellRef? = null)

/** What the text field of one spot holds. Its text starts with one hidden space, so that deleting at the start can be noticed. */
@Stable class SpotField(val spot: Spot) {
    val focus = FocusRequester()
    var value by mutableStateOf(TextFieldValue(" "))

    /** Takes over the page's text; the caret stays with the letters around it. */
    fun follow(text: String) {
        val old = value.text.drop(1)
        if (old == text) return
        val prefix = old.commonPrefixWith(text).length
        val suffix = old.drop(prefix).commonSuffixWith(text.drop(prefix)).length
        fun move(at: Int): Int {
            val o = at - 1
            return 1 + when {
                o <= prefix -> o.coerceAtLeast(0)
                o >= old.length - suffix -> text.length - (old.length - o)
                else -> text.length - suffix
            }
        }
        value = TextFieldValue(" $text", TextRange(move(value.selection.start), move(value.selection.end)))
    }

    val start: Int get() = (value.selection.min - 1).coerceAtLeast(0)
    val end: Int get() = (value.selection.max - 1).coerceAtLeast(0)
    fun select(from: Int, to: Int = from) { value = value.copy(selection = TextRange(from + 1, to + 1)) }
}

/** The list over the keyboard after typing `/` or `@`. */
data class Suggesting(val sign: Char, val from: Int, val query: String)

/** The page body on screen: its blocks, the caret, and every way to change them. */
@Stable class EditorState(val session: PageSession, val store: WorkspaceStore) {
    var blocks by mutableStateOf(session.state.value.blocks)
        private set
    var focused by mutableStateOf<Spot?>(null)
    var suggesting by mutableStateOf<Suggesting?>(null)
    /** Styles for the next typed letters, set while nothing is selected. */
    var nextStyle by mutableStateOf<Style?>(null)
    /** Blocks picked for doing something with several at once; null when not picking. */
    var picked by mutableStateOf<Set<String>?>(null)
    val open = mutableStateMapOf<String, Boolean>()
    val uploading = mutableStateListOf<String>()
    private val fields = HashMap<Spot, SpotField>()
    private var waiting: Pair<Spot, Int>? = null
    val canEdit: Boolean get() = session.canEdit

    /** Shows the page as it is now. Unchanged blocks keep their objects, so only changed ones are drawn again. */
    fun sync() {
        val old = blocks.associateBy { it.id }
        blocks = session.state.value.blocks.map { b -> old[b.id]?.takeIf { it == b } ?: b }
        val ids = blocks.mapTo(HashSet()) { it.id }
        if (focused?.blockId?.let { it !in ids } == true) { focused = null; suggesting = null }
        picked = picked?.intersect(ids)
    }

    /** The blocks to draw: without those inside closed toggles. */
    val visible: List<Block> get() {
        val hidden = HashSet<String>()
        return blocks.filter { b ->
            val parent = b.parentId
            val gone = parent != null && (parent in hidden || find(parent)?.let { it.isToggle && open[it.id] != true } == true)
            if (gone) hidden += b.id
            !gone
        }
    }

    fun find(id: String?): Block? = blocks.find { it.id == id }
    val current: Block? get() = find(focused?.blockId)
    val currentField: SpotField? get() = focused?.let(fields::get)

    fun field(spot: Spot, text: String): SpotField = fields.getOrPut(spot) { SpotField(spot) }.also { f ->
        f.follow(text)
        waiting?.takeIf { it.first == spot }?.let { f.select(it.second.coerceAtMost(text.length)) }
    }

    /** The field is on screen now; gives it the caret if that is where the caret should go. */
    fun shown(spot: Spot) {
        if (waiting?.first == spot) {
            waiting = null
            runCatching { fields[spot]?.focus?.requestFocus() }
        }
    }

    fun forget(spot: Spot) { if (focused != spot) fields.remove(spot) }

    fun placeCaret(caret: Caret?) { if (caret != null) placeCaret(Spot(caret.blockId), caret.offset.toInt()) }

    fun placeCaret(spot: Spot, offset: Int) {
        val f = fields[spot]
        waiting = spot to offset
        if (f != null) {
            find(spot.blockId)?.takeIf { spot.cell == null }?.let { f.follow(it.text) }
            f.select(offset.coerceAtMost(f.value.text.length - 1))
            // The keyboard stays up when the caret moves before the old field goes.
            if (runCatching { f.focus.requestFocus() }.isSuccess) waiting = null
        }
    }

    fun <T> edit(change: uniffi.qotion_doc.PageDoc.() -> T): T {
        val result = session.edit(change)
        sync()
        return result
    }

    private fun styleBefore(runs: List<Run>, offset: Int): Style {
        var at = 0
        for (r in runs) {
            at += r.text.length
            if (at >= offset && r.embed == null && offset > 0) return r.style.copy(link = r.style.link.takeIf { at > offset })
        }
        return PLAIN
    }

    private fun runsAt(spot: Spot): List<Run> {
        val block = find(spot.blockId) ?: return emptyList()
        return spot.cell?.let { block.table?.getOrNull(it.row.toInt())?.getOrNull(it.column.toInt())?.runs.orEmpty() } ?: block.runs
    }

    /** The keyboard changed a field. */
    fun typed(f: SpotField, next: TextFieldValue) {
        val spot = f.spot
        val block = find(spot.blockId) ?: return
        val old = f.value.text
        if (next.text == old) {
            val moved = next.selection != f.value.selection
            f.value = next.copy(selection = TextRange(next.selection.start.coerceAtLeast(1), next.selection.end.coerceAtLeast(1)))
            if (moved) { nextStyle = null; suggesting = suggesting?.takeIf { f.start > it.from } }
            return
        }
        if (!canEdit) return
        val before = old.drop(1)
        if (next.text == before && f.value.selection.collapsed && f.start == 0) {
            if (spot.cell == null) placeCaret(edit { endUndoStep(); backspaceAtStart(block.id) })
            f.value = f.value.copy(text = f.value.text)
            return
        }
        val now = if (next.text.startsWith(' ')) next.text.drop(1) else next.text
        val caret = (next.selection.end - if (next.text.startsWith(' ')) 1 else 0).coerceIn(0, now.length)
        val tail = now.drop(caret)
        val suffix = if (before.endsWith(tail)) tail.length else before.commonSuffixWith(now).length
        val prefix = before.dropLast(suffix).commonPrefixWith(now.dropLast(suffix)).length
        val from = prefix
        val to = before.length - suffix
        val added = now.substring(prefix, now.length - suffix).replace("\r", "")
        val style = nextStyle ?: styleBefore(runsAt(spot), if (from == 0 && to > 0) 1 else from)

        if ('\n' in added && block.kind != "codeBlock") {
            f.value = f.value.copy(text = old)
            if (spot.cell != null) {
                edit { replaceText(block.id, spot.cell, from.toUInt(), to.toUInt(), added.trim('\n').replace('\n', ' '), style) }
                return
            }
            newLines(block, from, to, added, style)
            return
        }
        f.value = TextFieldValue(" $now", TextRange(caret + 1), next.composition?.takeIf { next.text.startsWith(' ') && it.max <= now.length + 1 })
        edit { replaceText(block.id, spot.cell, from.toUInt(), to.toUInt(), added, style) }
        if (spot.cell == null && added.length == 1 && (added == " " || added == "`" || added == "-") && caret <= 6) {
            edit { applyShortcut(block.id) }?.let(::placeCaret)
        }
        suggest(f, now, caret)
    }

    private fun suggest(f: SpotField, text: String, caret: Int) {
        val block = find(f.spot.blockId)
        if (block?.kind == "codeBlock") { suggesting = null; return }
        val at = text.substring(0, caret).lastIndexOfAny(charArrayOf('/', '@'))
        val sign = text.getOrNull(at)
        val query = if (at >= 0) text.substring(at + 1, caret) else ""
        val fits = at >= 0 && (at == 0 || text[at - 1].isWhitespace()) && query.length <= 24 && !query.startsWith(' ') && query.count { it == ' ' } <= 1 && MENTION !in query
        suggesting = if (fits && !(sign == '/' && f.spot.cell != null)) Suggesting(sign!!, at, query) else null
    }

    private fun newLines(block: Block, from: Int, to: Int, added: String, style: Style) {
        suggesting = null
        val lines = added.split('\n')
        edit {
            endUndoStep()
            if (from != to || lines[0].isNotEmpty()) replaceText(block.id, null, from.toUInt(), to.toUInt(), lines[0], style)
        }
        var id = block.id
        var offset = from + lines[0].length
        for (line in lines.drop(1)) {
            val folded = find(id)?.let { it.isToggle && open[it.id] != true } == true
            val caret = edit { enter(id, offset.toUInt(), offset.toUInt(), folded) } ?: break
            id = caret.blockId
            offset = caret.offset.toInt()
            if (line.isNotEmpty()) {
                edit { replaceText(id, null, offset.toUInt(), offset.toUInt(), line, PLAIN) }
                offset += line.length
            }
        }
        placeCaret(Spot(id), offset)
    }

    /** Takes the typed `/query` or `@query` out of the text again. */
    private fun clearQuery(): SpotField? {
        val f = currentField ?: return null
        val s = suggesting ?: return f
        suggesting = null
        edit { replaceText(f.spot.blockId, f.spot.cell, s.from.toUInt(), f.start.coerceAtLeast(s.from).toUInt(), "", PLAIN) }
        find(f.spot.blockId)?.let { if (f.spot.cell == null) f.follow(it.text) else f.follow(runsAt(f.spot).joinToString("") { r -> r.text }) }
        f.select(s.from)
        return f
    }

    fun type(text: String) {
        val f = currentField ?: return
        val value = f.value
        typed(f, TextFieldValue(value.text.replaceRange(value.selection.min, value.selection.max, text), TextRange(value.selection.min + text.length)))
    }

    fun mention(embed: Embed) {
        val f = clearQuery() ?: return
        val at = f.start
        edit {
            insertEmbed(f.spot.blockId, f.spot.cell, at.toUInt(), embed)
            replaceText(f.spot.blockId, f.spot.cell, (at + 1).toUInt(), (at + 1).toUInt(), " ", PLAIN)
        }
        f.follow(runsAt(f.spot).joinToString("") { it.text })
        f.select(at + 2)
    }

    /** Puts a block of this kind at the caret: text kinds change an empty block, others go below. */
    fun insert(kind: String, props: Map<String, PropValue> = emptyMap()): String? {
        clearQuery()
        val here = current ?: blocks.lastOrNull()
        val empty = here != null && here.kind == "paragraph" && here.runs.isEmpty() && !here.hasChildren
        edit { endUndoStep() }
        if (kind in TEXT_KINDS && here != null && empty) {
            edit { turnInto(here.id, kind, props) }
            if (find(here.id)?.isToggle == true) open[here.id] = true
            placeCaret(Spot(here.id), 0)
            return here.id
        }
        val id = edit { insertAfter(here?.id, kind, props) } ?: return null
        if (kind in TEXT_KINDS) { if (find(id)?.isToggle == true) open[id] = true; placeCaret(Spot(id), 0) }
        else {
            if (empty) edit { delete(listOf(here!!.id)) }
            val next = blocks.getOrNull(blocks.indexOfFirst { it.id == id } + 1)
            if (next == null) edit { insertAfter(id, "paragraph", emptyMap()) }?.let { if (kind == "divider") placeCaret(Spot(it), 0) }
            if (kind == "table") placeCaret(Spot(id, CellRef(0u, 0u)), 0)
        }
        return id
    }

    fun turnInto(ids: Collection<String>, kind: String, props: Map<String, PropValue>) {
        val at = currentField?.start ?: 0
        for (id in ids) if (find(id)?.hasText == true) {
            edit { turnInto(id, kind, props) }
            if (find(id)?.isToggle == true) open[id] = true
        }
        if (ids.size == 1 && focused?.blockId == ids.first()) placeCaret(Spot(ids.first()), at)
    }

    /** The style shared by everything selected, or of the next letters. */
    val activeStyle: Style get() {
        val f = currentField ?: return PLAIN
        if (f.start == f.end) return nextStyle ?: styleBefore(runsAt(f.spot), f.start)
        var at = 0
        val inside = runsAt(f.spot).filter { r -> val from = at; at += r.text.length; from < f.end && at > f.start }
        return Style(
            inside.all { it.style.bold }, inside.all { it.style.italic }, inside.all { it.style.underline }, inside.all { it.style.strike }, inside.all { it.style.code },
            inside.firstOrNull()?.style?.textColor, inside.firstOrNull()?.style?.backgroundColor, inside.firstNotNullOfOrNull { it.style.link },
        )
    }

    fun style(change: StyleChange) {
        val f = currentField ?: return
        if (f.start == f.end) {
            val s = activeStyle
            nextStyle = when (change) {
                is StyleChange.Bold -> s.copy(bold = change.on)
                is StyleChange.Italic -> s.copy(italic = change.on)
                is StyleChange.Underline -> s.copy(underline = change.on)
                is StyleChange.Strike -> s.copy(strike = change.on)
                is StyleChange.Code -> s.copy(code = change.on)
                is StyleChange.TextColor -> s.copy(textColor = change.color)
                is StyleChange.BackgroundColor -> s.copy(backgroundColor = change.color)
                is StyleChange.Link -> s.copy(link = change.href)
            }
        } else edit { format(f.spot.blockId, f.spot.cell, f.start.toUInt(), f.end.toUInt(), change) }
    }

    /** Link or mention touching the caret. */
    val linkAtCaret: Run? get() {
        val f = currentField ?: return null
        var at = 0
        for (r in runsAt(f.spot)) {
            val from = at
            at += r.text.length
            if (f.start in from..at && (r.style.link != null || r.embed is Embed.Page) && f.start == f.end) return r
        }
        return null
    }

    /** The whole link around the caret, or what is selected. */
    fun linkRange(): Pair<Int, Int>? {
        val f = currentField ?: return null
        if (f.start != f.end) return f.start to f.end
        var at = 0
        for (r in runsAt(f.spot)) {
            val from = at
            at += r.text.length
            if (r.style.link != null && f.start in from..at) return from to at
        }
        return null
    }

    fun undo() { edit { undo() } }
    fun redo() { edit { redo() } }

    /** Starts writing at the end of the page. */
    fun writeAtEnd() {
        if (!canEdit) return
        val last = blocks.lastOrNull { it.depth == 0u }
        if (last != null && last.kind == "paragraph" && last.runs.isEmpty() && !last.hasChildren) placeCaret(Spot(last.id), 0)
        else edit { insertAfter(last?.id, "paragraph", emptyMap()) }?.let { placeCaret(Spot(it), 0) }
    }

    fun writeAtStart(text: String = "") {
        val first = blocks.firstOrNull()
        val id = if (first != null && first.kind == "paragraph" && first.runs.isEmpty()) first.id else edit { insertAfter(null, "paragraph", emptyMap()) } ?: return
        if (text.isNotEmpty()) edit { replaceText(id, null, 0u, 0u, text, PLAIN) }
        placeCaret(Spot(id), 0)
    }

    /** The picked blocks as text, for copying elsewhere. */
    fun asText(ids: Set<String>): String = blocks.filter { it.id in ids }.joinToString("\n") { b ->
        val lead = when (b.kind) {
            "bulletListItem", "toggleListItem" -> "- "
            "numberedListItem" -> "${b.number ?: 1}. "
            "checkListItem" -> if (b.props["checked"] == "true") "[x] " else "[ ] "
            "heading" -> "#".repeat(b.level) + " "
            "quote" -> "> "
            "divider" -> "---"
            else -> ""
        }
        "  ".repeat(b.depth.toInt()) + lead + (b.table?.joinToString("\n") { row -> row.joinToString("\t") { c -> c.runs.joinToString("", transform = ::runText) } } ?: b.runs.joinToString("", transform = ::runText))
    }

    fun runText(run: Run): String = when (val e = run.embed) {
        is Embed.User -> "@" + (store.state.value.people[e.userId] ?: "Someone")
        is Embed.Page -> store.state.value.page(e.pageId)?.title?.ifEmpty { "New page" } ?: "Page"
        is Embed.Date -> "@" + dateWords(e.date)
        null -> run.text
    }
}

fun dateWords(date: String): String {
    val day = runCatching { java.time.LocalDate.parse(date.take(10)) }.getOrNull() ?: return date
    val away = java.time.temporal.ChronoUnit.DAYS.between(java.time.LocalDate.now(), day)
    return when (away) { 0L -> "Today"; 1L -> "Tomorrow"; -1L -> "Yesterday"; else -> app.qotion.core.formatDay(day) }
}
