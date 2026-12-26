package app.qotion.android

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.qotion.core.WorkspaceStore
import coil3.compose.AsyncImage
import coil3.network.NetworkHeaders
import coil3.network.httpHeaders
import coil3.request.ImageRequest
import uniffi.qotion_doc.Block
import uniffi.qotion_doc.CellRef
import uniffi.qotion_doc.Embed
import uniffi.qotion_doc.PropValue
import uniffi.qotion_doc.Run

/** The text of a block as drawn: styled, with mentions written out. [text] and the drawing count letters differently, so both maps are kept. */
class Drawn(val text: AnnotatedString, private val toDrawn: IntArray, private val toText: IntArray, private val runs: List<Run>) {
    /** For the text field, whose text has one hidden space in front. */
    val mapping = object : OffsetMapping {
        override fun originalToTransformed(offset: Int) = toDrawn[(offset - 1).coerceIn(0, toDrawn.size - 1)]
        override fun transformedToOriginal(offset: Int) = toText[offset.coerceIn(0, toText.size - 1)] + 1
    }

    fun runAt(drawnOffset: Int): Run? {
        val at = toText.getOrNull(drawnOffset) ?: return null
        var from = 0
        for (r in runs) {
            val end = from + r.text.length
            // A mention is one letter in the text and a whole name on screen.
            if (at in from until end || (r.embed != null && drawnOffset in toDrawn[from] until toDrawn[end])) return r
            from = end
        }
        return null
    }

    val length: Int get() = toDrawn.size - 1
}

fun draw(runs: List<Run>, c: Colors, nameOf: (Run) -> String): Drawn {
    val toDrawn = ArrayList<Int>()
    val toText = ArrayList<Int>()
    val text = buildAnnotatedString {
        for (r in runs) {
            val s = r.style
            val mention = r.embed != null
            val span = SpanStyle(
                color = when {
                    s.link != null -> c.link
                    r.embed is Embed.User || r.embed is Embed.Date -> c.text2
                    s.code -> if (c.dark) Color(0xFFEB7A74) else Color(0xFFC7372F)
                    else -> s.textColor?.let(c.inkText::get) ?: Color.Unspecified
                },
                background = if (s.code) c.hover else s.backgroundColor?.let(c.inkBack::get) ?: Color.Unspecified,
                fontWeight = if (s.bold) FontWeight.Bold else if (r.embed is Embed.Page) FontWeight.Medium else null, fontStyle = if (s.italic) FontStyle.Italic else null,
                fontFamily = if (s.code) FontFamily.Monospace else null, fontSize = if (s.code) 14.sp else androidx.compose.ui.unit.TextUnit.Unspecified,
                textDecoration = TextDecoration.combine(listOfNotNull(TextDecoration.Underline.takeIf { s.underline || s.link != null || r.embed is Embed.Page }, TextDecoration.LineThrough.takeIf { s.strike })),
            )
            withStyle(span) {
                if (mention) {
                    val name = nameOf(r).ifEmpty { "…" }
                    toDrawn += length
                    val at = toDrawn.size - 1
                    for (i in name.indices) toText += if (i < (name.length + 1) / 2) at else at + 1
                    append(name)
                } else for (ch in r.text) {
                    toDrawn += length
                    toText += toDrawn.size - 1
                    append(ch)
                }
            }
        }
    }
    toDrawn += text.length
    toText += toDrawn.size - 1
    return Drawn(text, toDrawn.toIntArray(), toText.toIntArray(), runs)
}

@Composable fun EditorState.drawn(runs: List<Run>): Drawn {
    val c = colors
    val state = store.state.value
    return remember(runs, c, state.members, state.pages) {
        draw(runs, c) { run -> if (run.embed is Embed.Page) (store.state.value.page((run.embed as Embed.Page).pageId)?.icon?.let { "$it " } ?: "") + runText(run) else runText(run) }
    }
}

@Composable private fun styleOf(block: Block, small: Boolean): TextStyle {
    val ink = block.props["textColor"]?.let(colors.inkText::get) ?: colors.text
    val base = if (small) 14 else 16
    return when (block.kind) {
        "heading" -> listOf(27, 22, 19).getOrElse(block.level - 1) { 19 }.let { TextStyle(ink, it.sp, FontWeight.SemiBold, lineHeight = (it * 1.3).sp) }
        "codeBlock" -> TextStyle(ink, 14.sp, fontFamily = FontFamily.Monospace, lineHeight = 21.sp)
        else -> TextStyle(ink, base.sp, lineHeight = (base * 1.5).sp)
    }
}

/** The text of one spot: a field while the page can be changed, plain text otherwise. */
@Composable fun SpotText(editor: EditorState, spot: Spot, runs: List<Run>, style: TextStyle, hint: String, modifier: Modifier = Modifier, code: Boolean = false, onOpen: (Run) -> Unit) {
    val drawn = editor.drawn(runs)
    val field = editor.field(spot, runs.joinToString("") { it.text })
    var layout by remember { mutableStateOf<TextLayoutResult?>(null) }
    val focused = editor.focused == spot
    val latest by rememberUpdatedState(drawn)
    val open by rememberUpdatedState(onOpen)
    val editing by rememberUpdatedState(focused)
    // A tap on a link opens it, unless the caret is already in this text.
    val links = Modifier.pointerInput(Unit) {
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            val hit = layout?.takeIf { !editing }?.let { l ->
                val line = l.getLineForVerticalPosition(down.position.y)
                if (down.position.x > l.getLineRight(line)) null else latest.runAt(l.getOffsetForPosition(down.position))
            }?.takeIf { it.style.link != null || it.embed is Embed.Page } ?: return@awaitEachGesture
            val up = waitForUpOrCancellation(PointerEventPass.Initial) ?: return@awaitEachGesture
            if (up.uptimeMillis - down.uptimeMillis < viewConfiguration.longPressTimeoutMillis) { up.consume(); open(hit) }
        }
    }
    BasicTextField(
        field.value, { editor.typed(field, it) },
        modifier.then(links).focusRequester(field.focus).onFocusChanged {
            if (it.isFocused) { if (editor.focused != spot) { editor.focused = spot; editor.nextStyle = null; editor.suggesting = null } }
            else if (editor.focused == spot) { editor.focused = null; editor.suggesting = null }
        }.semantics { contentDescription = hint },
        readOnly = !editor.canEdit, enabled = editor.picked == null, textStyle = style, cursorBrush = SolidColor(colors.link),
        keyboardOptions = if (code) KeyboardOptions(KeyboardCapitalization.None, false) else KeyboardOptions(KeyboardCapitalization.Sentences),
        visualTransformation = remember(drawn) {
            VisualTransformation { typed ->
                if (typed.length - 1 == drawn.length) TransformedText(drawn.text, drawn.mapping) else TransformedText(typed, OffsetMapping.Identity)
            }
        },
        onTextLayout = { layout = it },
        decorationBox = { inner ->
            Box(Modifier.fillMaxWidth()) {
                if (runs.isEmpty() && hint.isNotEmpty() && (focused || code || !hint.startsWith("Write"))) BasicHint(hint, style)
                inner()
            }
        },
    )
    LaunchedEffect(spot) { editor.shown(spot) }
    DisposableEffect(spot) { onDispose { editor.forget(spot) } }
}

@Composable private fun BasicHint(text: String, style: TextStyle) = androidx.compose.foundation.text.BasicText(text, style = style.copy(color = colors.text3.copy(alpha = colors.text3.alpha * 0.7f)), maxLines = 1)

private fun hintOf(block: Block): String = when (block.kind) {
    "heading" -> if (block.isToggle) "Toggle heading ${block.level}" else "Heading ${block.level}"
    "bulletListItem", "numberedListItem" -> "List"
    "checkListItem" -> "To-do"
    "toggleListItem" -> "Toggle"
    "quote" -> "Empty quote"
    "callout" -> "Type something"
    "codeBlock" -> "Code"
    else -> "Write, or type / for blocks"
}

@Composable fun fileModel(store: WorkspaceStore, url: String): Any {
    val context = LocalContext.current
    return remember(url) {
        val here = url.startsWith("/") || url.startsWith(store.api.server.origin + "/")
        val request = ImageRequest.Builder(context).data(if (url.startsWith("/")) store.api.server.origin + url else url)
        if (here) request.httpHeaders(NetworkHeaders.Builder().apply { store.api.fileHeaders().forEach { (k, v) -> set(k, v) } }.build())
        request.build()
    }
}

/** What a block's tap or menu asks the page screen to do. */
class BlockActions(val open: (Run) -> Unit, val menu: (Block) -> Unit, val icon: (Block) -> Unit, val language: (Block) -> Unit, val comments: (String) -> Unit, val file: (Block) -> Unit)

@Composable fun BlockRow(editor: EditorState, block: Block, previous: Block?, next: Block?, small: Boolean, comments: Int, actions: BlockActions) {
    val store = editor.store
    val callout = generateSequence(block) { editor.find(it.parentId) }.lastOrNull { it.kind == "callout" }
    val picked = editor.picked?.contains(block.id) == true
    val back = callout?.let { (colors.inkBack[it.props["backgroundColor"] ?: "gray"] ?: Color.Transparent) }
    val firstInCallout = callout?.id == block.id
    val lastInCallout = callout != null && (next == null || generateSequence(next) { editor.find(it.parentId) }.none { it.id == callout.id })
    val shape = RoundedCornerShape(if (firstInCallout) 8.dp else 0.dp, if (firstInCallout) 8.dp else 0.dp, if (lastInCallout) 8.dp else 0.dp, if (lastInCallout) 8.dp else 0.dp)
    val base = callout?.depth?.toInt() ?: 0
    val wide = block.kind == "databaseView"
    val above = when {
        block.kind == "heading" && previous != null -> listOf(22, 16, 12).getOrElse(block.level - 1) { 12 }
        firstInCallout -> 5
        else -> 0
    }
    val tapPick = if (editor.picked != null) Modifier.clickable { editor.picked = editor.picked!!.let { if (block.id in it) it - block.id else it + block.id } } else Modifier
    Box(Modifier.fillMaxWidth().padding(top = above.dp).then(tapPick).background(if (picked) colors.link.copy(alpha = 0.16f) else Color.Transparent)) {
        val box = if (back == null) Modifier else Modifier.clip(shape).background(back)
            .then(if (back == Color.Transparent && firstInCallout && lastInCallout) Modifier.border(1.dp, colors.border, shape) else Modifier)
            .padding(start = 12.dp, end = 12.dp, top = if (firstInCallout) 9.dp else 0.dp, bottom = if (lastInCallout) 9.dp else 0.dp)
        Row(
            Modifier.fillMaxWidth().padding(horizontal = if (wide) 0.dp else 20.dp).padding(start = (base * 24).dp).then(box).padding(start = ((block.depth.toInt() - base) * 24).dp)
                .then(if (block.kind == "quote") Modifier.height(IntrinsicSize.Min) else Modifier),
        ) {
            val style = styleOf(block, small)
            val tint = if (block.kind != "callout") block.props["backgroundColor"]?.let(colors.inkBack::get) else null
            val lead = Modifier.size(26.dp, (style.lineHeight.value + 4).dp)
            when (block.kind) {
                "bulletListItem" -> Box(lead, Alignment.Center) { T(listOf("•", "◦", "▪")[block.depth.toInt() % 3], size = 18, color = style.color) }
                "numberedListItem" -> Box(lead, Alignment.Center) { T("${block.number ?: 1u}.", color = style.color, size = style.fontSize.value.toInt(), lines = 1) }
                "checkListItem" -> {
                    val on = block.props["checked"] == "true"
                    Box(lead.clickable(editor.canEdit && editor.picked == null, role = Role.Checkbox) { editor.edit { setProp(block.id, "checked", PropValue.Flag(!on)) } }, Alignment.CenterStart) {
                        Tick(on, 18)
                    }
                }
                "quote" -> Box(Modifier.padding(end = 14.dp, top = 3.dp, bottom = 3.dp).width(3.dp).fillMaxHeight().background(style.color))
                "callout" -> block.props["icon"]?.takeIf { it.isNotEmpty() }?.let { icon ->
                    Box(Modifier.padding(end = 6.dp).size(26.dp, 30.dp).clip(RoundedCornerShape(4.dp)).clickable(editor.canEdit) { actions.icon(block) }, Alignment.Center) { T(icon, size = 18) }
                }
                else -> if (block.isToggle) Box(lead.clip(RoundedCornerShape(4.dp)).clickable(onClickLabel = "Open or close") { editor.open[block.id] = editor.open[block.id] != true }, Alignment.CenterStart) {
                    Glyph(if (editor.open[block.id] == true) Icons.ChevronDown else Icons.ChevronRight, if (editor.open[block.id] == true) "Close" else "Open", size = 18.dp, color = style.color)
                }
            }
            val done = block.kind == "checkListItem" && block.props["checked"] == "true"
            Box(Modifier.weight(1f).then(if (tint != null) Modifier.background(tint, RoundedCornerShape(3.dp)) else Modifier)) {
                when (block.kind) {
                    "codeBlock" -> Column(Modifier.fillMaxWidth().padding(vertical = 4.dp).clip(RoundedCornerShape(6.dp)).background(colors.sidebar).padding(14.dp)) {
                        T((block.props["language"] ?: "text").replaceFirstChar { it.uppercase() }, Modifier.clickable(editor.canEdit) { actions.language(block) }.padding(bottom = 6.dp), 12, colors.text3)
                        SpotText(editor, Spot(block.id), block.runs, style, "Code", Modifier.fillMaxWidth(), code = true, onOpen = actions.open)
                    }
                    "divider" -> Box(Modifier.fillMaxWidth().combinedClickable(editor.picked == null, onLongClick = { actions.menu(block) }) { if (editor.canEdit) actions.menu(block) }.padding(vertical = 12.dp)) { Rule() }
                    "image" -> ImageBlock(editor, block, actions)
                    "file" -> FileBlock(block, actions)
                    "table" -> TableBlock(editor, block, style, actions)
                    "databaseView" -> EmbeddedDatabase(editor, block, actions)
                    in TEXT_KINDS -> SpotText(
                        editor, Spot(block.id), block.runs, if (done) style.copy(color = colors.text3, textDecoration = TextDecoration.LineThrough) else style, if (editor.blocks.size == 1 && block.kind == "paragraph") "Tap here to start writing" else hintOf(block),
                        Modifier.fillMaxWidth().padding(vertical = 3.dp), onOpen = actions.open,
                    )
                    else -> T("This block can't be shown in the app yet.", Modifier.padding(vertical = 8.dp), 14, colors.text3)
                }
            }
            if (comments > 0) Row(Modifier.clip(RoundedCornerShape(4.dp)).clickable { actions.comments(block.id) }.padding(horizontal = 4.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Glyph(Icons.Comment, "Comments", size = 16.dp, color = colors.text3)
                T("$comments", size = 12, color = colors.text3)
            }
        }
    }
}

@Composable fun Tick(on: Boolean, size: Int) = Box(
    Modifier.size(size.dp).clip(RoundedCornerShape(3.dp)).background(if (on) colors.link else Color.Transparent).border(1.5.dp, if (on) colors.link else colors.text2, RoundedCornerShape(3.dp)), Alignment.Center,
) { if (on) Glyph(Icons.Check, "Done", size = (size * 0.75).dp, color = Color.White) }

@Composable private fun ImageBlock(editor: EditorState, block: Block, actions: BlockActions) {
    val url = block.props["url"].orEmpty()
    if (block.id in editor.uploading) return Row(Modifier.fillMaxWidth().padding(vertical = 4.dp).clip(RoundedCornerShape(6.dp)).background(colors.sidebar).padding(16.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        CircularProgressIndicator(Modifier.size(18.dp), color = colors.text3, strokeWidth = 2.dp)
        T("Uploading", size = 15, color = colors.text2)
    }
    if (url.isEmpty()) return MenuCard(Icons.Page, "Add an image") { actions.file(block) }
    Column(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
        var failed by remember(url) { mutableStateOf(false) }
        if (failed) MenuCard(Icons.Page, "This image couldn't be loaded") { actions.file(block) }
        else AsyncImage(
            fileModel(editor.store, url), block.props["caption"]?.ifEmpty { null } ?: block.props["name"], Modifier.fillMaxWidth().heightIn(min = 60.dp).clip(RoundedCornerShape(4.dp)).combinedClickable(editor.picked == null, onLongClick = { actions.menu(block) }) { actions.file(block) },
            contentScale = ContentScale.FillWidth, onError = { failed = true },
        )
        block.props["caption"]?.takeIf { it.isNotEmpty() }?.let { T(it, Modifier.padding(top = 4.dp), 13, colors.text2) }
    }
}

@Composable private fun MenuCard(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, onClick: () -> Unit) =
    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp).clip(RoundedCornerShape(6.dp)).background(colors.sidebar).clickable(onClick = onClick).padding(14.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        Glyph(icon, color = colors.text3)
        T(label, size = 15, color = colors.text2, lines = 1)
    }

@Composable private fun FileBlock(block: Block, actions: BlockActions) {
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(4.dp)).combinedClickable(onLongClick = { actions.menu(block) }) { actions.file(block) }.padding(vertical = 8.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
        Glyph(Icons.Paperclip)
        T(block.props["name"]?.ifEmpty { null } ?: "Add a file", lines = 1)
    }
}

@Composable private fun TableBlock(editor: EditorState, block: Block, style: TextStyle, actions: BlockActions) {
    val rows = block.table.orEmpty()
    val columns = rows.maxOfOrNull { it.size } ?: 0
    Column(Modifier.fillMaxWidth().padding(vertical = 6.dp)) {
        Column(Modifier.horizontalScroll(rememberScrollState()).border(1.dp, colors.border)) {
            rows.forEachIndexed { r, row ->
                if (r > 0) Rule(Modifier.width((columns * 150).dp))
                Row(Modifier.height(IntrinsicSize.Min)) {
                    row.forEachIndexed { c, cell ->
                        if (c > 0) Box(Modifier.width(1.dp).fillMaxHeight().background(colors.border))
                        Box(Modifier.width(149.dp).fillMaxHeight().background(if (cell.header) colors.sidebar else Color.Transparent).padding(horizontal = 9.dp, vertical = 7.dp)) {
                            SpotText(editor, Spot(block.id, CellRef(r.toUInt(), c.toUInt())), cell.runs, style.copy(fontSize = 15.sp, lineHeight = 21.sp, fontWeight = if (cell.header) FontWeight.Medium else null), "", Modifier.fillMaxWidth(), onOpen = actions.open)
                        }
                    }
                }
            }
        }
        if (editor.focused?.blockId == block.id && editor.canEdit) Row(Modifier.padding(top = 4.dp).horizontalScroll(rememberScrollState()), Arrangement.spacedBy(6.dp)) {
            val at = editor.focused?.cell
            Chip("Row", icon = Icons.Plus) { editor.edit { insertRow(block.id, (at?.row ?: (rows.size - 1).toUInt()) + 1u) } }
            Chip("Column", icon = Icons.Plus) { editor.edit { insertColumn(block.id, (at?.column ?: (columns - 1).toUInt()) + 1u) } }
            if (at != null && rows.size > 1) Chip("Delete row") { editor.edit { deleteRow(block.id, at.row) } }
            if (at != null && columns > 1) Chip("Delete column") { editor.edit { deleteColumn(block.id, at.column) } }
        }
    }
}
