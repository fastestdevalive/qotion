package app.qotion.android

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import app.qotion.core.ApiException
import app.qotion.core.CommentThread
import app.qotion.core.Cover
import app.qotion.core.Database
import app.qotion.core.FileItem
import app.qotion.core.FileMeta
import app.qotion.core.PageDetail
import app.qotion.core.PageSession
import app.qotion.core.PropertyDef
import app.qotion.core.PropertyType
import app.qotion.core.ViewType
import app.qotion.core.WorkspaceStore
import app.qotion.core.cellValue
import app.qotion.core.bool
import app.qotion.core.filesOf
import app.qotion.core.isEmptyValue
import app.qotion.core.js
import app.qotion.core.jsonOf
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.RequestBody
import okio.BufferedSink
import okio.source
import uniffi.qotion_doc.Block
import uniffi.qotion_doc.Embed
import uniffi.qotion_doc.PropValue
import uniffi.qotion_doc.Run
import uniffi.qotion_doc.StyleChange
import java.time.LocalDate

/** An open page: what the server says about it, its body, and its comments. It lives on when the phone is turned. */
class PageModel(val store: WorkspaceStore, val id: String) : ViewModel() {
    val detail = MutableStateFlow<PageDetail?>(null)
    val problem = MutableStateFlow<String?>(null)
    val threads = MutableStateFlow<List<CommentThread>>(emptyList())
    val session = MutableStateFlow<PageSession?>(null)
    var editor: EditorState? = null
        private set
    /** This page was just made here, so the title gets the keyboard. */
    var fresh = false

    init {
        store.markOpen(id, true)
        load()
        viewModelScope.launch { store.commentsChanged.collect { if (it == id) loadComments() } }
        viewModelScope.launch { store.state.collect { s -> if (s.online && problem.value != null) load() } }
    }

    fun load() {
        viewModelScope.launch {
            try {
                store.readPage(id) { d ->
                    problem.value = null
                    detail.value = d
                    if (!d.isDatabase && session.value == null) {
                        val s = store.openPage(id, d.canEdit)
                        editor = EditorState(s, store)
                        session.value = s
                    }
                }
            } catch (e: ApiException) {
                problem.value = if (e.status == 403 || e.status == 404) "This page doesn't exist, or you don't have access to it." else e.message
            }
        }
        viewModelScope.launch { loadComments() }
    }

    suspend fun loadComments() { try { threads.value = store.comments(id) } catch (_: ApiException) { } }

    override fun onCleared() {
        session.value?.close()
        store.markOpen(id, false)
    }
}

private sealed interface PageSheet {
    data object Menu : PageSheet
    data object Icon : PageSheet
    data object CoverPick : PageSheet
    data object Insert : PageSheet
    data object Turn : PageSheet
    data object ColorPick : PageSheet
    data object LinkEdit : PageSheet
    data object MovePage : PageSheet
    data object LinkDatabase : PageSheet
    data class BlockMenu(val id: String) : PageSheet
    data class CalloutIcon(val id: String) : PageSheet
    data class Language(val id: String) : PageSheet
    data class Comments(val blockId: String?) : PageSheet
    data class Value(val def: PropertyDef) : PageSheet
}

@Composable fun PageScreen(id: String, blockId: String?) {
    val store = LocalStage.current.store
    val nav = LocalNav.current
    val context = LocalContext.current
    val model = viewModel(key = id) { PageModel(store, id) }
    val state by store.state.collectAsStateWithLifecycle()
    val detail by model.detail.collectAsStateWithLifecycle()
    val problem by model.problem.collectAsStateWithLifecycle()
    val threads by model.threads.collectAsStateWithLifecycle()
    val session by model.session.collectAsStateWithLifecycle()
    val body = session?.state?.collectAsState()?.value
    val editor = model.editor
    var sheet by remember { mutableStateOf<PageSheet?>(null) }
    val list = rememberLazyListState()
    LaunchedEffect(session) { session?.state?.collect { editor?.sync() } }

    val page = state.page(id)?.let { live -> detail?.page?.copy(title = live.title, icon = live.icon, cover = live.cover, smallText = live.smallText) ?: live } ?: detail?.page
    val canEdit = detail?.canEdit == true
    val isDatabase = detail?.isDatabase == true || id in state.databaseIds
    val rowIn = page?.takeIf { it.parentType == "collection" }?.collectionId
    val rows = rowIn?.let { store.database(it) }
    val rowState = rows?.state?.collectAsStateWithLifecycle()?.value
    val row = rowState?.row(id)
    val title = if (row != null) titleOf(row, rowState) else page?.title.orEmpty()
    val icon = if (row != null) row.icon ?: page?.icon else page?.icon

    fun setTitle(text: String) {
        val def = rowState?.titleDef
        if (rows != null && def != null) rows.setValue(id, def.id, app.qotion.core.richText(text)) else store.changePage(id, "title" to js(text))
    }

    // Files
    var target by remember { mutableStateOf<((FileMeta) -> Unit)?>(null) }
    var pendingBlock by remember { mutableStateOf<String?>(null) }
    fun send(uri: Uri?) {
        val done = target ?: return
        target = null
        if (uri == null) return
        val waiting = pendingBlock
        waiting?.let { editor?.uploading?.add(it) }
        store.scope.launch(Dispatchers.Main) {
            store.attempt { store.upload(context, id, uri) }?.let(done)
            waiting?.let { editor?.uploading?.remove(it) }
        }
    }
    val photo = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia(), ::send)
    val document = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument(), ::send)
    fun pickInto(block: String, image: Boolean) {
        pendingBlock = block
        target = { file ->
            editor?.edit {
                setProp(block, "url", PropValue.Text(file.url))
                setProp(block, "name", PropValue.Text(file.name))
            }
        }
        if (image) photo.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) else document.launch(arrayOf("*/*"))
    }

    fun openRun(run: Run) {
        val embed = run.embed
        if (embed is Embed.Page) nav.page(embed.pageId)
        else run.style.link?.let { link -> store.pageInLink(link)?.let { nav.page(it) } ?: context.openWeb(link) }
    }
    val actions = BlockActions(
        ::openRun, { sheet = PageSheet.BlockMenu(it.id) }, { sheet = PageSheet.CalloutIcon(it.id) }, { sheet = PageSheet.Language(it.id) }, { sheet = PageSheet.Comments(it) },
    ) { block ->
        val url = block.props["url"].orEmpty()
        if (url.isEmpty()) { if (editor?.canEdit == true) pickInto(block.id, block.kind == "image") } else store.openFile(context, url, block.props["name"].orEmpty())
    }

    Column(Modifier.fillMaxSize().background(colors.bg).imePadding()) {
        Row(Modifier.fillMaxWidth().statusBarsPadding().height(52.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(Icons.ChevronLeft, "Back") { nav.back() }
            Row(Modifier.weight(1f).clickable { (rowIn ?: page?.parentPageId)?.let { nav.page(it) } ?: nav.home() }.padding(vertical = 10.dp), Arrangement.spacedBy(6.dp), Alignment.CenterVertically) {
                val parent = rowIn?.let { rowState?.collection?.title ?: state.page(it)?.title } ?: page?.parentPageId?.let { state.page(it)?.title }
                if (list.firstVisibleItemIndex > 0) { PageIcon(icon, 17.dp, isDatabase); T(title.ifEmpty { "New page" }, size = 15, weight = FontWeight.Medium, lines = 1) }
                else T(parent?.ifEmpty { "New page" } ?: state.teams.find { it.id == page?.teamId }?.let { if (it.kind == "personal") "Private" else it.name }.orEmpty(), size = 14, color = colors.text2, lines = 1)
            }
            body?.peers?.distinctBy { it.userId }?.take(3)?.forEach { Box(Modifier.padding(end = 2.dp)) { Avatar(it.name, 24.dp, it.userId) } }
            if (body?.unsent == true && (body.connected.not() || !state.online)) T("Saved on phone", Modifier.padding(horizontal = 4.dp), 12, colors.text3)
            if (threads.isNotEmpty() || page != null) Box {
                IconButton(Icons.Comment, "Comments") { sheet = PageSheet.Comments(null) }
                if (threads.isNotEmpty()) T("${threads.size}", Modifier.align(Alignment.TopEnd).offset((-5).dp, 5.dp), 11, colors.text2)
            }
            IconButton(Icons.More, "Page menu") { sheet = PageSheet.Menu }
        }
        val note = when {
            page?.trashedAt != null || body?.reason == "trashed" -> "This page is in the trash."
            body?.reason == "editor-outdated" -> "Update the app to edit this page."
            body?.reason == "too-large" -> "This page is too large to edit."
            body?.reason == "permission" && !state.online -> null
            else -> null
        }
        note?.let { Row(Modifier.fillMaxWidth().background(colors.tint("yellow").pill.copy(alpha = 0.5f)).padding(horizontal = 16.dp, vertical = 7.dp), verticalAlignment = Alignment.CenterVertically) {
            T(it, Modifier.weight(1f), 13, colors.text2)
            if (page?.trashedAt != null) T("Restore", Modifier.clickable { store.scope.launch(Dispatchers.Main) { store.attempt { store.restorePage(id) }; model.load() } }.padding(4.dp), 13, colors.link)
        } }
        if (page == null) { if (problem != null) Empty(problem!!, Icons.Page, "Try again") { model.load() } else Busy(); return@Column }

        val dbUi = remember(id) { DbUi(null) }
        val pieces = if (isDatabase) databasePieces(store.database(id), dbUi, false, canEdit, title, { nav.page(it) }) else emptyList()
        val visible = editor?.visible.orEmpty()
        val counts = remember(threads) { threads.groupingBy { it.blockId }.eachCount() }

        LaunchedEffect(blockId, visible.isNotEmpty()) {
            val at = visible.indexOfFirst { it.id == blockId }
            if (blockId != null && at >= 0) list.scrollToItem(at + 1, -200)
        }
        LazyColumn(Modifier.weight(1f).fillMaxWidth(), list, PaddingValues(bottom = 24.dp)) {
            item("page-head") {
                Column(Modifier.fillMaxWidth()) {
                    val cover = Cover.of(page.cover)
                    val open = if (canEdit) Modifier.clickable(onClickLabel = "Change icon") { sheet = PageSheet.Icon } else Modifier
                    val big: @Composable (Modifier) -> Unit = { at -> androidx.compose.material3.Text(icon.orEmpty(), at.clip(RoundedCornerShape(8.dp)).then(open), fontSize = 58.sp, lineHeight = 68.sp) }
                    if (cover != null) Box(Modifier.fillMaxWidth().height(if (icon.isNullOrEmpty()) 150.dp else 184.dp)) {
                        CoverView(cover, Modifier.fillMaxWidth().height(150.dp).then(if (canEdit) Modifier.clickable(onClickLabel = "Change cover") { sheet = PageSheet.CoverPick } else Modifier), store)
                        if (!icon.isNullOrEmpty()) big(Modifier.align(Alignment.BottomStart).padding(horizontal = 16.dp))
                    }
                    Column(Modifier.padding(horizontal = 20.dp)) {
                        if (!icon.isNullOrEmpty() && cover == null) big(Modifier.padding(top = 14.dp))
                        if (canEdit && (icon.isNullOrEmpty() || cover == null)) Row(Modifier.padding(top = 6.dp), Arrangement.spacedBy(4.dp)) {
                            if (icon.isNullOrEmpty()) QuietButton(Icons.Sun, "Add icon") { sheet = PageSheet.Icon }
                            if (cover == null) QuietButton(Icons.Page, "Add cover") { sheet = PageSheet.CoverPick }
                        }
                        TitleField(title, canEdit && page.trashedAt == null, model.fresh, isDatabase, ::setTitle) { rest -> editor?.writeAtStart(rest) }
                        if (isDatabase) store.database(id).state.collectAsStateWithLifecycle().value.collection?.takeIf { it.description.isNotEmpty() && !it.descriptionHidden }?.let { T(it.description, Modifier.padding(bottom = 8.dp), 15, colors.text2) }
                    }
                    if (rows != null && rowState != null && row != null) RowProperties(rows, rowState, row, canEdit) { sheet = PageSheet.Value(it) }
                }
            }
            items(pieces, { it.key }) { it.content() }
            if (!isDatabase && editor != null) {
                if (body?.ready != true) item("page-busy") { if (body?.reason == "permission") Empty("You don't have access to this page's text.") else if (!state.online) Empty("This page hasn't been opened on this phone before, so it needs a connection.") else Busy() }
                else itemsIndexed(visible, { _, b -> b.id }, { _, b -> b.kind }) { i, block ->
                    BlockRow(editor, block, visible.getOrNull(i - 1), visible.getOrNull(i + 1), page.smallText, counts[block.id] ?: 0, actions)
                }
                item("page-end") { Box(Modifier.fillMaxWidth().height(320.dp).pointerInput(editor) { detectTapGestures { editor.writeAtEnd() } }) }
            }
        }
        if (editor != null) {
            val picked = editor.picked
            if (picked != null) PickedBar(editor, picked)
            else if (editor.focused != null && editor.canEdit) {
                editor.suggesting?.let { Suggestions(editor, it, onImage = { insertFile(editor, true, ::pickInto) }, onFile = { insertFile(editor, false, ::pickInto) }, onLinkDatabase = { sheet = PageSheet.LinkDatabase }) }
                EditorBar(editor, { sheet = it })
            } else Box(Modifier.windowInsetsPadding(WindowInsets.navigationBars))
        }
    }

    when (val s = sheet) {
        null -> Unit
        PageSheet.Menu -> PageMenu(id, { sheet = null }, isRow = rowIn != null, onTrashed = { nav.back() }, extra = {
            if (editor?.canEdit == true && editor.blocks.isNotEmpty()) MenuRow("Select blocks", Icons.Checkbox) { sheet = null; editor.picked = emptySet() }
            if (canEdit && !isDatabase) SwitchRow("Small text", page?.smallText == true, Icons.Lines) { store.changePage(id, "smallText" to js(it)); model.load() }
            if (editor?.canEdit == true) MenuRow("Undo", Icons.Reset, enabled = body?.canUndo == true) { editor.undo() }
        }) { nav.page(it) }
        PageSheet.Icon -> EmojiSheet({ sheet = null }, !icon.isNullOrEmpty()) { store.changePage(id, "icon" to (it?.let(::js) ?: JsonNull)); model.detail.value = model.detail.value?.let { d -> d.copy(page = d.page.copy(icon = it)) }; rows?.let { r -> store.scope.launch { kotlinx.coroutines.delay(800); r.refreshRow(id) } } }
        PageSheet.CoverPick -> CoverSheet({ sheet = null }, page?.cover != null, onPhoto = {
            sheet = null
            pendingBlock = null
            target = { file -> val c = jsonOf("v" to js(1.0), "kind" to js("file"), "fileId" to js(file.id), "positionY" to js(50.0)); store.changePage(id, "cover" to c); model.detail.value = model.detail.value?.let { d -> d.copy(page = d.page.copy(cover = c)) } }
            photo.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
        }) { c -> store.changePage(id, "cover" to (c ?: JsonNull)); model.detail.value = model.detail.value?.let { d -> d.copy(page = d.page.copy(cover = c)) } }
        is PageSheet.Comments -> CommentsSheet(model, editor, s.blockId, canEdit) { sheet = null }
        is PageSheet.Value -> if (rows != null && rowState != null) ValueEditor(s.def, row?.props?.get(s.def.id), rows, rowState, rememberQueryContext(store, rowState.related), id, { sheet = null }) { rows.setValue(id, s.def.id, it) }
        else -> if (editor != null) EditorSheet(s, editor, id, { sheet = it }, { insertFile(editor, true, ::pickInto) }, { insertFile(editor, false, ::pickInto) }, ::pickInto)
    }
}

private fun insertFile(editor: EditorState, image: Boolean, pick: (String, Boolean) -> Unit) { editor.insert(if (image) "image" else "file")?.let { pick(it, image) } }

@Composable private fun QuietButton(icon: ImageVector, label: String, onClick: () -> Unit) = Row(Modifier.clip(RoundedCornerShape(6.dp)).clickable(onClick = onClick).padding(horizontal = 6.dp, vertical = 8.dp), Arrangement.spacedBy(5.dp), Alignment.CenterVertically) {
    Glyph(icon, size = 15.dp, color = colors.text3)
    T(label, size = 14, color = colors.text3)
}

@Composable private fun TitleField(title: String, canEdit: Boolean, focus: Boolean, database: Boolean, onChange: (String) -> Unit, onEnter: (String) -> Unit) {
    var text by remember { mutableStateOf(title) }
    var typing by remember { mutableStateOf(false) }
    val requester = remember { FocusRequester() }
    LaunchedEffect(title, typing) { if (!typing) text = title }
    if (focus) LaunchedEffect(Unit) { runCatching { requester.requestFocus() } }
    val style = TextStyle(colors.text, 30.sp, FontWeight.Bold, lineHeight = 37.sp)
    BasicTextField(
        text, { next ->
            if ('\n' in next) { val (a, b) = next.split('\n', limit = 2); text = a; onChange(a); onEnter(b) } else { text = next.take(500); onChange(text) }
        },
        Modifier.fillMaxWidth().padding(top = 6.dp, bottom = 10.dp).focusRequester(requester).onFocusChanged { typing = it.isFocused }, readOnly = !canEdit, textStyle = style, cursorBrush = SolidColor(colors.link),
        keyboardOptions = KeyboardOptions(KeyboardCapitalization.Sentences),
        decorationBox = { inner -> Box { if (text.isEmpty()) androidx.compose.foundation.text.BasicText(if (database) "New database" else "New page", style = style.copy(color = colors.text3.copy(alpha = 0.3f))); inner() } },
    )
}

@Composable private fun RowProperties(db: Database, state: app.qotion.core.DatabaseState, row: app.qotion.core.Row, canEdit: Boolean, onEdit: (PropertyDef) -> Unit) {
    val store = LocalStage.current.store
    val context = LocalContext.current
    val ctx = rememberQueryContext(store, state.related)
    var all by rememberSaveable { mutableStateOf(false) }
    var adding by remember { mutableStateOf(false) }
    val defs = state.defs.filter { it.type != PropertyType.Title }
    val shown = if (all || defs.size <= 8) defs else defs.filterIndexed { i, d -> i < 6 || !isEmptyValue(d, cellValue(row, d.id, state.schema)) }
    Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp)) {
        for (def in shown) {
            val value = cellValue(row, def.id, state.schema)
            Row(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(6.dp)).combinedClickable(onLongClick = { onEdit(def) }) {
                    val link = (value as? kotlinx.serialization.json.JsonPrimitive)?.content.orEmpty()
                    when {
                        def.type == PropertyType.Url && link.isNotEmpty() -> context.openWeb(if ("://" in link) link else "https://$link")
                        !canEdit || def.type.computed || def.type == PropertyType.Unknown -> Unit
                        def.type == PropertyType.Checkbox -> db.setValue(row.id, def.id, js(value.bool != true))
                        else -> onEdit(def)
                    }
                }.heightIn(min = 40.dp).padding(horizontal = 6.dp, vertical = 7.dp),
                Arrangement.spacedBy(8.dp),
            ) {
                Row(Modifier.width(132.dp).padding(top = 1.dp), Arrangement.spacedBy(7.dp), Alignment.CenterVertically) { Glyph(iconOf(def.type), size = 16.dp, color = colors.text3); T(def.name, size = 15, color = colors.text2, lines = 1) }
                Box(Modifier.weight(1f).padding(top = 1.dp)) {
                    if (def.type != PropertyType.Checkbox && isEmptyValue(def, value)) T("Empty", size = 15, color = colors.text3.copy(alpha = 0.6f)) else ValueView(def, value, state, ctx, store, wrap = true)
                }
            }
        }
        if (shown.size < defs.size) QuietButton(Icons.ChevronDown, "${defs.size - shown.size} more properties") { all = true }
        if (canEdit) QuietButton(Icons.Plus, "Add a property") { adding = true }
        Rule(Modifier.padding(top = 8.dp, bottom = 10.dp))
    }
    if (adding) NewPropertySheet(state, { adding = false }) { name, type, config -> adding = false; store.scope.launch(Dispatchers.Main) { store.attempt { db.addProperty(name, type, config) } } }
}

// The bar over the keyboard

@Composable private fun EditorBar(editor: EditorState, open: (PageSheet) -> Unit) {
    val focus = LocalFocusManager.current
    val style = editor.activeStyle
    val block = editor.current
    val selecting = editor.currentField?.let { it.start != it.end } == true
    val state by editor.session.state.collectAsState()
    Column(Modifier.fillMaxWidth().background(colors.bg)) {
        editor.linkAtCaret?.let { run ->
            val nav = LocalNav.current
            val context = LocalContext.current
            Row(Modifier.padding(horizontal = 12.dp, vertical = 4.dp), Arrangement.spacedBy(8.dp)) {
                Chip(if (run.embed != null) "Open ${editor.runText(run)}" else "Open link", true, Icons.ArrowUpRight) {
                    (run.embed as? Embed.Page)?.let { nav.page(it.pageId) } ?: run.style.link?.let { editor.store.pageInLink(it)?.let { p -> nav.page(p) } ?: context.openWeb(it) }
                }
                if (run.style.link != null) Chip("Edit link") { open(PageSheet.LinkEdit) }
            }
        }
        Rule()
        Row(Modifier.fillMaxWidth().navigationBarsPadding().height(46.dp), verticalAlignment = Alignment.CenterVertically) {
            Row(Modifier.weight(1f).horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically) {
                val styles: @Composable () -> Unit = {
                    BarText("B", "Bold", style.bold, FontWeight.Bold) { editor.style(StyleChange.Bold(!style.bold)) }
                    BarText("I", "Italic", style.italic, italic = true) { editor.style(StyleChange.Italic(!style.italic)) }
                    BarText("U", "Underline", style.underline, line = androidx.compose.ui.text.style.TextDecoration.Underline) { editor.style(StyleChange.Underline(!style.underline)) }
                    BarText("S", "Strikethrough", style.strike, line = androidx.compose.ui.text.style.TextDecoration.LineThrough) { editor.style(StyleChange.Strike(!style.strike)) }
                    BarText("<>", "Code", style.code) { editor.style(StyleChange.Code(!style.code)) }
                    if (selecting) BarIcon(Icons.Link, "Link", style.link != null) { open(PageSheet.LinkEdit) }
                    BarText("A", "Color", style.textColor != null || style.backgroundColor != null) { open(PageSheet.ColorPick) }
                }
                if (selecting) styles()
                BarIcon(Icons.Plus, "Insert block") { open(PageSheet.Insert) }
                if (block?.hasText == true) BarText("Aa", "Turn into") { open(PageSheet.Turn) }
                BarIcon(Icons.At, "Mention") { editor.type(if (editor.currentField?.let { f -> f.start == 0 || f.value.text.getOrNull(f.start) == ' ' } == true) "@" else " @") }
                if (!selecting && editor.focused?.cell == null) {
                    BarIcon(Icons.DoubleLeft, "Outdent", enabled = (block?.depth ?: 0u) > 0u) { block?.let { b -> editor.edit { outdent(b.id) } } }
                    BarIcon(Icons.DoubleRight, "Indent") { block?.let { b -> editor.edit { indent(b.id) } } }
                }
                if (!selecting) styles()
                BarIcon(Icons.Undo, "Undo", enabled = state.canUndo) { editor.undo() }
                BarIcon(Icons.Redo, "Redo", enabled = state.canRedo) { editor.redo() }
                BarIcon(Icons.ArrowUp, "Move up") { block?.let { b -> editor.edit { moveByOne(b.id, false) } } }
                BarIcon(Icons.ArrowDown, "Move down") { block?.let { b -> editor.edit { moveByOne(b.id, true) } } }
                BarIcon(Icons.Comment, "Comment") { block?.let { open(PageSheet.Comments(it.id)) } }
                BarIcon(Icons.More, "Block menu") { block?.let { open(PageSheet.BlockMenu(it.id)) } }
            }
            Box(Modifier.width(1.dp).height(24.dp).background(colors.border))
            BarIcon(Icons.ChevronDown, "Hide keyboard") { focus.clearFocus() }
        }
    }
}

@Composable private fun BarIcon(icon: ImageVector, label: String, on: Boolean = false, enabled: Boolean = true, onClick: () -> Unit) =
    Box(Modifier.size(44.dp, 40.dp).clip(RoundedCornerShape(6.dp)).background(if (on) colors.hover else androidx.compose.ui.graphics.Color.Transparent).clickable(enabled, label, onClick = onClick), Alignment.Center) { Glyph(icon, label, size = 20.dp, color = if (!enabled) colors.text3.copy(alpha = 0.3f) else if (on) colors.link else colors.text) }

@Composable private fun BarText(text: String, label: String, on: Boolean = false, weight: FontWeight = FontWeight.Medium, italic: Boolean = false, line: androidx.compose.ui.text.style.TextDecoration? = null, onClick: () -> Unit) =
    Box(Modifier.size(44.dp, 40.dp).clip(RoundedCornerShape(6.dp)).background(if (on) colors.hover else androidx.compose.ui.graphics.Color.Transparent).clickable(onClickLabel = label, onClick = onClick).clearAndSetSemantics { contentDescription = label; onClick { onClick(); true } }, Alignment.Center) {
        androidx.compose.material3.Text(text, color = if (on) colors.link else colors.text, fontSize = 17.sp, fontWeight = weight, fontStyle = if (italic) androidx.compose.ui.text.font.FontStyle.Italic else null, textDecoration = line)
    }

@Composable private fun PickedBar(editor: EditorState, picked: Set<String>) {
    val context = LocalContext.current
    val nav = LocalNav.current
    androidx.activity.compose.BackHandler { editor.picked = null }
    Rule()
    Row(Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 12.dp).height(54.dp), Arrangement.spacedBy(2.dp), Alignment.CenterVertically) {
        T(if (picked.isEmpty()) "Tap blocks to select" else "${picked.size} selected", Modifier.weight(1f), 15, colors.text2)
        if (picked.isNotEmpty()) {
            IconButton(Icons.Copy, "Copy") { context.copyText(editor.asText(picked)); editor.picked = null; nav.say("Copied") }
            IconButton(Icons.Trash, "Delete", color = colors.danger) { editor.picked = null; editor.edit { endUndoStep(); delete(picked.toList()) }; nav.say("Deleted", "Undo") { editor.undo() } }
        }
        Chip("Done", true) { editor.picked = null }
    }
}

// Inserting

private class Insertable(val label: String, val icon: ImageVector, val words: String = "", val run: () -> Unit)

private fun flag(on: Boolean) = PropValue.Flag(on)
private fun level(n: Int, toggle: Boolean = false) = mapOf("level" to PropValue.Number(n.toLong()), "isToggleable" to flag(toggle))

private val KINDS: List<Triple<String, String, Map<String, PropValue>>> = listOf(
    Triple("Text", "paragraph", emptyMap()), Triple("To-do list", "checkListItem", emptyMap()), Triple("Heading 1", "heading", level(1)), Triple("Heading 2", "heading", level(2)), Triple("Heading 3", "heading", level(3)),
    Triple("Bulleted list", "bulletListItem", emptyMap()), Triple("Numbered list", "numberedListItem", emptyMap()), Triple("Toggle list", "toggleListItem", emptyMap()), Triple("Quote", "quote", emptyMap()),
    Triple("Callout", "callout", emptyMap()), Triple("Code", "codeBlock", emptyMap()), Triple("Toggle heading 1", "heading", level(1, true)), Triple("Toggle heading 2", "heading", level(2, true)), Triple("Toggle heading 3", "heading", level(3, true)),
)

private fun kindIcon(kind: String, label: String): ImageVector = when (kind) {
    "checkListItem" -> Icons.Checkbox
    "bulletListItem", "numberedListItem" -> Icons.List
    "toggleListItem" -> Icons.ChevronRight
    "quote" -> Icons.Comment
    "callout" -> Icons.Bell
    "codeBlock" -> Icons.Expand
    "heading" -> if (label.startsWith("Toggle")) Icons.ChevronRight else Icons.Hash
    else -> Icons.Lines
}

@Composable private fun insertables(editor: EditorState, onImage: () -> Unit, onFile: () -> Unit, onLinkDatabase: () -> Unit): List<Insertable> {
    val store = editor.store
    val nav = LocalNav.current
    val pageId = editor.session.pageId
    fun run(work: suspend () -> Unit) { store.scope.launch(Dispatchers.Main) { store.attempt { work() } } }
    fun teamId() = store.state.value.page(pageId)?.teamId ?: store.state.value.teams.first().id
    fun database(type: ViewType) = Insertable("${type.label} view", iconOf(type), "database inline ${type.key}") {
        val id = editor.insert("databaseView") ?: return@Insertable
        editor.uploading += id
        run {
            try {
                val (database, view) = store.createInlineDatabase(pageId, type)
                editor.edit { setProp(id, "databaseId", PropValue.Text(database)); setProp(id, "viewId", PropValue.Text(view)) }
            } catch (e: ApiException) {
                editor.edit { delete(listOf(id)) }
                throw e
            } finally { editor.uploading -= id }
        }
    }
    return KINDS.map { (label, kind, props) -> Insertable(label, kindIcon(kind, label), kind) { editor.insert(kind, props) } }.toMutableList().apply {
        add(1, Insertable("Page", Icons.Page, "subpage new") { run { val page = store.createPage(teamId(), pageId); editor.mention(Embed.Page(page.id)); nav.page(page.id) } })
        add(Insertable("Divider", Icons.Menu, "line rule") { editor.insert("divider") })
        add(Insertable("Table", Icons.Table, "simple") { editor.insert("table") })
        add(Insertable("Image", Icons.Page, "photo picture media", onImage))
        add(Insertable("File", Icons.Paperclip, "upload media", onFile))
        addAll(listOf(ViewType.Table, ViewType.Board, ViewType.List, ViewType.Calendar).map(::database))
        add(Insertable("Linked view of data source", Icons.ArrowUpRight, "database linked", onLinkDatabase))
    }
}

/** A new database inside a page, as the web app makes one: a view of the asked kind and three empty rows. */
suspend fun WorkspaceStore.createInlineDatabase(pageId: String, type: ViewType): Pair<String, String> {
    val made = createDatabase(null, pageId, inline = true)
    val db = database(made.collection.id)
    db.load()
    db.addProperty("Tags", PropertyType.MultiSelect, jsonOf("options" to JsonArray(emptyList())))
    val visible = js(db.now.defs.map { it.id })
    val config = when (type) {
        ViewType.Board -> jsonOf("visible" to visible, "group" to jsonOf("propertyId" to js(db.addProperty("Status", PropertyType.Status).def!!.id), "hideEmpty" to js(false), "sort" to js("manual")))
        ViewType.Calendar -> jsonOf("visible" to visible, "calendarBy" to js(db.addProperty("Date", PropertyType.Date).def!!.id))
        else -> jsonOf("visible" to visible)
    }
    val view = db.addView(type.label, type, config).config.id
    made.views.forEach { db.deleteView(it.config.id) }
    val ctx = app.qotion.core.QueryContext(java.time.Instant.now(), java.time.ZoneId.systemDefault())
    if (type != ViewType.Calendar) repeat(3) { db.addRow(null, ctx) }
    return made.collection.id to view
}

@Composable private fun Suggestions(editor: EditorState, s: Suggesting, onImage: () -> Unit, onFile: () -> Unit, onLinkDatabase: () -> Unit) {
    val state by editor.store.state.collectAsStateWithLifecycle()
    val words = s.query.trim().lowercase()
    @Composable fun Line(label: String, lead: @Composable () -> Unit, onClick: () -> Unit) = Row(Modifier.fillMaxWidth().clickable(onClick = onClick).heightIn(min = 44.dp).padding(horizontal = 16.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) { lead(); T(label, size = 15, lines = 1) }
    Rule()
    LazyColumn(Modifier.fillMaxWidth().heightIn(max = 210.dp).background(colors.raised)) {
        if (s.sign == '/') Unit else {
            val days = listOf("Today" to 0L, "Tomorrow" to 1L, "Yesterday" to -1L).filter { it.first.lowercase().startsWith(words) }
            if (words.isNotEmpty() || days.size == 3) items(days, { it.first }) { (name, away) -> Line(name, { Glyph(Icons.Calendar) }) { editor.mention(Embed.Date(LocalDate.now().plusDays(away).toString())) } }
            items(state.members.filter { it.name.contains(words, true) }.take(8), { it.userId }) { m -> Line(m.name, { Avatar(m.name, 22.dp, m.userId) }) { editor.mention(Embed.User(m.userId)) } }
            items(state.pages.filter { !it.isTemplate && it.id != editor.session.pageId && it.title.contains(words, true) }.sortedByDescending { it.updatedAt }.take(12), { it.id }) { p -> Line(p.title.ifEmpty { "New page" }, { PageIcon(p.icon, 20.dp, p.id in state.databaseIds) }) { editor.mention(Embed.Page(p.id)) } }
        }
        if (s.sign == '/') item { Column { insertables(editor, onImage, onFile, onLinkDatabase).filter { words.isEmpty() || it.label.lowercase().contains(words) || it.words.lowercase().contains(words) }.forEach { i -> Line(i.label, { Glyph(i.icon) }) { i.run() } } } }
    }
}

@Composable private fun EditorSheet(sheet: PageSheet, editor: EditorState, pageId: String, open: (PageSheet?) -> Unit, onImage: () -> Unit, onFile: () -> Unit, pick: (String, Boolean) -> Unit) {
    val close = { open(null) }
    val nav = LocalNav.current
    val context = LocalContext.current
    // The sheet takes the keyboard away; what it changes is the spot the caret was in when it opened.
    val at = remember { editor.focused to editor.currentField?.value }
    fun back(work: () -> Unit) {
        close()
        at.first?.let { spot -> at.second?.let { v -> editor.placeCaret(spot, (v.selection.min - 1).coerceAtLeast(0)); editor.focused = spot; editor.currentField?.let { f -> f.value = f.value.copy(selection = v.selection) } } }
        work()
    }
    when (sheet) {
        PageSheet.Insert -> Sheet(close, "Insert") { insertables(editor, onImage, onFile) { open(PageSheet.LinkDatabase) }.forEach { i -> MenuRow(i.label, i.icon) { if (i.label.startsWith("Linked")) i.run() else back(i.run) } } }
        PageSheet.LinkDatabase -> LinkDatabase(close) { c ->
            back {
                val id = editor.insert("databaseView")
                if (id != null) editor.store.scope.launch(Dispatchers.Main) {
                    editor.store.attempt {
                        val bundle = editor.store.api.get<app.qotion.core.CollectionBundle>("${editor.store.base}/collections/${c.id}")
                        val visible = js(bundle.properties.mapNotNull { it.def?.id })
                        val view = editor.store.api.post<app.qotion.core.ViewAnswer>("${editor.store.base}/collections/${c.id}/views", jsonOf("name" to js("Table"), "type" to js("table"), "hostPageId" to js(pageId), "config" to jsonOf("visible" to visible))).view
                        editor.edit { setProp(id, "databaseId", PropValue.Text(c.id)); setProp(id, "viewId", PropValue.Text(view.config.id)) }
                    } ?: editor.edit { delete(listOf(id)) }
                }
            }
        }
        PageSheet.Turn -> Sheet(close, "Turn into") {
            val block = at.first?.let { editor.find(it.blockId) }
            KINDS.forEach { (label, kind, props) ->
                val now = block?.kind == kind && (kind != "heading" || (props["level"] == PropValue.Number(block.level.toLong()) && block.isToggle == (props["isToggleable"] == flag(true))))
                MenuRow(label, kindIcon(kind, label), checked = now) { back { block?.let { editor.turnInto(listOf(it.id), kind, props) } } }
            }
        }
        PageSheet.ColorPick -> ColorSheet(close, "Color", editor.activeStyle.textColor, editor.activeStyle.backgroundColor) { text, color -> back { editor.style(if (text) StyleChange.TextColor(color) else StyleChange.BackgroundColor(color)) } }
        PageSheet.LinkEdit -> {
            val now = remember { editor.linkAtCaret?.style?.link ?: editor.activeStyle.link }
            Prompt("Link", now.orEmpty(), "Save", "https://", KeyboardOptions(KeyboardCapitalization.None, false, androidx.compose.ui.text.input.KeyboardType.Uri), allowEmpty = true, onClose = close) { url ->
                back {
                    editor.linkRange()?.let { (from, to) -> editor.currentField?.select(from, to) }
                    editor.style(StyleChange.Link(url.ifEmpty { null }?.let { if ("://" in it || it.startsWith("mailto:") || it.startsWith("/")) it else "https://$it" }))
                }
            }
        }
        is PageSheet.CalloutIcon -> EmojiSheet(close, true) { editor.edit { setProp(sheet.id, "icon", PropValue.Text(it.orEmpty())) } }
        is PageSheet.Language -> Sheet(close, "Code language") { LANGUAGES.forEach { l -> MenuRow(l.replaceFirstChar { it.uppercase() }, checked = editor.find(sheet.id)?.props?.get("language") == l) { close(); editor.edit { setProp(sheet.id, "language", PropValue.Text(l)) } } } }
        is PageSheet.BlockMenu -> {
            val block = editor.find(sheet.id) ?: return close()
            var part by remember { mutableStateOf<String?>(null) }
            when (part) {
                "color" -> return ColorSheet(close, "Block color", block.props["textColor"]?.takeIf { it != "default" }, block.props["backgroundColor"]?.takeIf { it != "default" }) { text, color -> close(); editor.edit { setProp(block.id, if (text) "textColor" else "backgroundColor", PropValue.Text(color ?: "default")) } }
                "caption" -> return Prompt("Caption", block.props["caption"].orEmpty(), "Save", allowEmpty = true, onClose = close) { editor.edit { setProp(block.id, "caption", PropValue.Text(it)) } }
                "turn" -> return Sheet(close, "Turn into") { KINDS.forEach { (label, kind, props) -> MenuRow(label, kindIcon(kind, label)) { back { editor.turnInto(listOf(block.id), kind, props) } } } }
            }
            Sheet(close) {
                if (editor.canEdit) {
                    if (block.hasText) MenuRow("Turn into", Icons.Reset) { part = "turn" }
                    if (block.hasText) MenuRow("Color", Icons.Sun) { part = "color" }
                    if (block.kind == "image" || block.kind == "file") { MenuRow("Replace", Icons.Import) { close(); pick(block.id, block.kind == "image") }; MenuRow("Caption", Icons.Lines) { part = "caption" } }
                    MenuRow("Duplicate", Icons.Copy) { close(); editor.edit { duplicate(block.id) } }
                    MenuRow("Move up", Icons.ArrowUp) { editor.edit { moveByOne(block.id, false) } }
                    MenuRow("Move down", Icons.ArrowDown) { editor.edit { moveByOne(block.id, true) } }
                    MenuRow("Select blocks", Icons.Checkbox) { close(); editor.focused = null; editor.picked = setOf(block.id) }
                }
                MenuRow("Comment", Icons.Comment) { open(PageSheet.Comments(block.id)) }
                MenuRow("Copy link to block", Icons.Link) { close(); context.copyText(editor.store.webLink(pageId) + "#" + block.id); nav.say("Link copied") }
                if (editor.canEdit) MenuRow("Delete", Icons.Trash, danger = true) { close(); editor.edit { endUndoStep(); delete(listOf(block.id)) }; nav.say("Deleted", "Undo") { editor.undo() } }
            }
        }
        else -> Unit
    }
}

private val LANGUAGES = listOf("text", "bash", "c", "cpp", "csharp", "css", "diff", "go", "graphql", "html", "java", "javascript", "json", "kotlin", "markdown", "php", "powershell", "python", "ruby", "rust", "sql", "swift", "typescript", "xml", "yaml")

@Composable private fun ColorSheet(onClose: () -> Unit, title: String, text: String?, back: String?, onPick: (Boolean, String?) -> Unit) = Sheet(onClose, title) {
    val names = listOf("gray", "brown", "red", "orange", "yellow", "green", "blue", "purple", "pink")
    for (isText in listOf(true, false)) {
        Heading(if (isText) "Text" else "Background")
        val now = if (isText) text else back
        for (row in (listOf<String?>(null) + names).chunked(5)) Row(Modifier.padding(horizontal = 14.dp)) {
            for (name in row) Box(Modifier.weight(1f).padding(5.dp).height(44.dp).clip(RoundedCornerShape(8.dp)).background(if (isText) colors.hover else name?.let(colors.inkBack::get) ?: colors.hover)
                .then(if (now == name) Modifier.border(2.dp, colors.link, RoundedCornerShape(8.dp)) else Modifier).clickable(onClickLabel = "${name ?: "default"}") { onPick(isText, name) }, Alignment.Center) { T("A", size = 18, color = if (isText) name?.let(colors.inkText::get) ?: colors.text else colors.text, weight = FontWeight.Medium) }
        }
    }
}

@Composable fun EmojiSheet(onClose: () -> Unit, canRemove: Boolean, onPick: (String?) -> Unit) {
    var text by remember { mutableStateOf("") }
    val words = text.trim().lowercase()
    Sheet(onClose, "Icon", full = true, scroll = false, action = { if (canRemove) Chip("Remove") { onClose(); onPick(null) } }) {
        Field(text, { text = it }, "Search emoji", Modifier.padding(horizontal = 16.dp, vertical = 6.dp), icon = Icons.Search)
        androidx.compose.foundation.lazy.grid.LazyVerticalGrid(androidx.compose.foundation.lazy.grid.GridCells.Adaptive(48.dp), Modifier.padding(horizontal = 10.dp)) {
            val list = if (words.isEmpty()) EMOJI else EMOJI.filter { it.second.contains(words) }
            items(list.size) { i -> Box(Modifier.size(48.dp).clip(RoundedCornerShape(8.dp)).clickable(onClickLabel = list[i].second) { onClose(); onPick(list[i].first) }, Alignment.Center) { androidx.compose.material3.Text(list[i].first, fontSize = 27.sp) } }
        }
    }
}

@Composable private fun CoverSheet(onClose: () -> Unit, has: Boolean, onPhoto: () -> Unit, onPick: (JsonElement?) -> Unit) = Sheet(onClose, "Cover", action = { if (has) Chip("Remove") { onClose(); onPick(null) } }) {
    MenuRow("Choose a photo", Icons.Import, onClick = onPhoto)
    for (row in COVERS.entries.chunked(3)) Row(Modifier.padding(horizontal = 14.dp)) {
        for ((id, brush) in row) Box(Modifier.weight(1f).padding(6.dp).height(64.dp).clip(RoundedCornerShape(8.dp)).background(brush).clickable(onClickLabel = id) { onClose(); onPick(jsonOf("v" to js(1.0), "kind" to js("gallery"), "id" to js(id))) })
    }
}

// Files

suspend fun WorkspaceStore.upload(context: Context, pageId: String, uri: Uri): FileMeta {
    val resolver = context.contentResolver
    val (name, size) = withContext(Dispatchers.IO) {
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c -> if (c.moveToFirst()) c.getString(0) to (if (c.isNull(1)) -1L else c.getLong(1)) else null } ?: ("file" to -1L)
    }
    val mime = resolver.getType(uri) ?: "application/octet-stream"
    val length = if (size >= 0) size else withContext(Dispatchers.IO) { resolver.openInputStream(uri)?.use { s -> var n = 0L; val b = ByteArray(65536); while (true) { val r = s.read(b); if (r < 0) break; n += r }; n } ?: 0L }
    return api.upload(workspaceId, pageId, name ?: "file", mime, length, object : RequestBody() {
        override fun contentType() = mime.toMediaTypeOrNull()
        override fun contentLength() = length
        override fun writeTo(sink: BufferedSink) { resolver.openInputStream(uri)!!.source().use(sink::writeAll) }
    })
}

/** Fetches a file with this person's sign-in and hands it to an app that can show it. */
fun WorkspaceStore.openFile(context: Context, url: String, name: String) {
    if (!url.startsWith("/") && !url.startsWith(api.server.origin)) return context.openWeb(url)
    scope.launch(Dispatchers.IO) {
        attempt {
            val request = okhttp3.Request.Builder().url(api.server.resolve(url)).apply { api.fileHeaders().forEach { (k, v) -> header(k, v) } }.build()
            api.server.send(request).use { response ->
                if (!response.isSuccessful) throw ApiException("FILE", "This file couldn't be opened.", response.code)
                val folder = java.io.File(context.cacheDir, "files").apply { mkdirs() }
                val file = java.io.File(folder, name.replace(Regex("[^\\p{L}\\p{N}._ -]"), "_").takeLast(80).ifEmpty { "file" })
                try { file.outputStream().use { response.body.byteStream().copyTo(it) } } catch (_: java.io.IOException) { throw ApiException(ApiException.NETWORK, "This file couldn't be downloaded.") }
                val uri = androidx.core.content.FileProvider.getUriForFile(context, context.packageName + ".files", file)
                val type = response.header("Content-Type")?.substringBefore(';') ?: "application/octet-stream"
                withContext(Dispatchers.Main) {
                    val open = android.content.Intent(android.content.Intent.ACTION_VIEW).setDataAndType(uri, type).addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION or android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
                    try { context.startActivity(open) } catch (_: android.content.ActivityNotFoundException) { throw ApiException("FILE", "No app on this phone opens this kind of file.") }
                }
            }
        }
    }
}

/** The page a link to this Qotion server names. */
fun WorkspaceStore.pageInLink(link: String): String? =
    if (link.startsWith("/") || link.startsWith(api.server.origin + "/")) Regex("/p/([0-9a-f-]{36})").find(link)?.groupValues?.get(1) else null

@Composable fun FilesSheet(def: PropertyDef, value: JsonElement?, rowId: String, store: WorkspaceStore, onClose: () -> Unit, onChange: (JsonElement?) -> Unit) {
    val context = LocalContext.current
    val files = filesOf(value)
    val latest by rememberUpdatedState(files)
    var busy by remember { mutableStateOf(false) }
    fun save(next: List<FileItem>) = onChange(if (next.isEmpty()) null else JsonArray(next.map { it.toJson() }))
    fun send(uri: Uri?) {
        uri ?: return
        busy = true
        store.scope.launch(Dispatchers.Main) { store.attempt { store.upload(context, rowId, uri) }?.let { save(latest + FileItem(it.id, null, it.name, it.mime)) }; busy = false }
    }
    val photo = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia(), ::send)
    val document = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument(), ::send)
    Sheet(onClose, def.name) {
        for (f in files) MenuRow(f.name, Icons.Paperclip, trail = { IconButton(Icons.Close, "Remove ${f.name}", Modifier.size(36.dp), size = 15.dp) { save(files - f) } }) { store.openFile(context, f.fileId?.let(store::fileUrl) ?: f.url.orEmpty(), f.name) }
        if (busy) MenuRow("Uploading…", Icons.Import, enabled = false) {}
        MenuRow("Add a photo", Icons.Plus) { photo.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo)) }
        MenuRow("Add a file", Icons.Paperclip) { document.launch(arrayOf("*/*")) }
    }
}
