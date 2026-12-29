package app.qotion.android

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.qotion.core.SelectOption

/** Plain text in the app's colours. */
@Composable fun T(
    text: String, modifier: Modifier = Modifier, size: Int = 16, color: Color = colors.text, weight: FontWeight? = null, lines: Int = Int.MAX_VALUE, align: TextAlign? = null,
) = Text(text, modifier, color = color, fontSize = size.sp, lineHeight = (size * 1.4).sp, fontWeight = weight, maxLines = lines, overflow = TextOverflow.Ellipsis, textAlign = align, letterSpacing = 0.sp)

@Composable fun Glyph(icon: ImageVector, label: String? = null, modifier: Modifier = Modifier, size: Dp = 20.dp, color: Color = colors.text2) = Icon(icon, label, modifier.size(size), tint = color)

/** An icon with a full-size touch target. */
@Composable fun IconButton(icon: ImageVector, label: String, modifier: Modifier = Modifier, enabled: Boolean = true, size: Dp = 22.dp, color: Color = colors.text2, onClick: () -> Unit) {
    Box(modifier.size(44.dp).clip(CircleShape).clickable(enabled, onClickLabel = label, role = Role.Button, onClick = onClick), Alignment.Center) {
        Glyph(icon, label, size = size, color = if (enabled) color else colors.text3.copy(alpha = 0.35f))
    }
}

/** A page's own emoji, or a page glyph. */
@Composable fun PageIcon(icon: String?, size: Dp = 20.dp, database: Boolean = false) {
    Box(Modifier.size(size + 2.dp), Alignment.Center) {
        if (icon.isNullOrEmpty()) Glyph(if (database) Icons.Database else Icons.Page, size = size, color = colors.text3)
        else Text(icon, fontSize = (size.value * 0.86f).sp, lineHeight = (size.value).sp)
    }
}

@Composable fun Avatar(name: String?, size: Dp = 24.dp, seed: String = name.orEmpty()) {
    val tints = listOf("blue", "green", "orange", "purple", "pink", "red", "brown", "yellow")
    val tint = colors.tint(tints[(seed.hashCode() and 0x7fffffff) % tints.size])
    Box(Modifier.size(size).clip(CircleShape).background(tint.dot), Alignment.Center) {
        Text((name?.trim()?.firstOrNull() ?: '?').uppercase(), color = Color.White, fontSize = (size.value * 0.46f).sp, lineHeight = (size.value * 0.6f).sp, fontWeight = FontWeight.Medium)
    }
}

@Composable fun Pill(option: SelectOption, dot: Boolean = false, onRemove: (() -> Unit)? = null) = Pill(option.name, option.color, dot, onRemove)

@Composable fun Pill(name: String, color: String?, dot: Boolean = false, onRemove: (() -> Unit)? = null) {
    val tint = colors.tint(color)
    Row(
        Modifier.clip(RoundedCornerShape(if (dot) 12.dp else 4.dp)).background(tint.pill).then(if (onRemove != null) Modifier.clickable(onClick = onRemove) else Modifier).padding(horizontal = if (dot) 8.dp else 6.dp, vertical = 1.dp),
        Arrangement.spacedBy(5.dp), Alignment.CenterVertically,
    ) {
        if (dot) Box(Modifier.size(8.dp).background(tint.dot, CircleShape))
        T(name, Modifier.weight(1f, fill = false), 14, tint.onPill, lines = 1)
        if (onRemove != null) Glyph(Icons.Close, "Remove $name", size = 12.dp, color = tint.onPill)
    }
}

@Composable fun TopBar(title: String, onBack: () -> Unit, actions: @Composable RowScope.() -> Unit = {}) {
    Row(Modifier.fillMaxWidth().background(colors.bg).statusBarsPadding().height(52.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(Icons.ChevronLeft, "Back", onClick = onBack)
        T(title, Modifier.weight(1f).padding(horizontal = 4.dp), 17, weight = FontWeight.SemiBold, lines = 1)
        actions()
    }
}

/** A sheet from the bottom, for menus and pickers. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable fun Sheet(onClose: () -> Unit, title: String? = null, full: Boolean = false, action: (@Composable () -> Unit)? = null, scroll: Boolean = true, content: @Composable ColumnScope.() -> Unit) {
    val state = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(onClose, sheetState = state, containerColor = colors.raised, contentColor = colors.text, tonalElevation = 0.dp, scrimColor = Color.Black.copy(alpha = 0.4f)) {
        val height = LocalConfiguration.current.screenHeightDp.dp
        Column(Modifier.fillMaxWidth().then(if (full) Modifier.height(height * 0.86f) else Modifier.heightIn(max = height * 0.86f)).imePadding()) {
            if (title != null || action != null) Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 12.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                T(title.orEmpty(), Modifier.weight(1f), 17, weight = FontWeight.SemiBold, lines = 1)
                action?.invoke()
            }
            Column((if (scroll) Modifier.verticalScroll(rememberScrollState()) else Modifier).fillMaxWidth().navigationBarsPadding().padding(bottom = 12.dp), content = content)
        }
    }
}

@Composable fun MenuRow(
    label: String, icon: ImageVector? = null, detail: String? = null, danger: Boolean = false, checked: Boolean = false, enabled: Boolean = true,
    lead: (@Composable () -> Unit)? = null, trail: (@Composable () -> Unit)? = null, onLong: (() -> Unit)? = null, onClick: () -> Unit,
) {
    val ink = when { !enabled -> colors.text3; danger -> colors.danger; else -> colors.text }
    Row(
        Modifier.fillMaxWidth().combinedClickable(enabled, onLongClick = onLong, onClick = onClick).heightIn(min = 48.dp).padding(horizontal = 20.dp, vertical = 8.dp),
        Arrangement.spacedBy(14.dp), Alignment.CenterVertically,
    ) {
        if (lead != null) lead() else if (icon != null) Glyph(icon, color = if (danger) colors.danger else colors.text2)
        T(label, Modifier.weight(1f), 16, ink, lines = 2)
        if (detail != null) T(detail, Modifier.widthLimit(), 15, colors.text3, lines = 1)
        if (checked) Glyph(Icons.Check, "Selected", size = 16.dp, color = colors.text)
        trail?.invoke()
    }
}

private fun Modifier.widthLimit() = this.then(Modifier.padding(start = 8.dp))

@Composable fun SwitchRow(label: String, on: Boolean, icon: ImageVector? = null, onChange: (Boolean) -> Unit) =
    MenuRow(label, icon, trail = { Switch(on, onChange) }) { onChange(!on) }

@Composable fun Heading(text: String) = T(text, Modifier.padding(start = 20.dp, end = 20.dp, top = 14.dp, bottom = 4.dp), 13, colors.text3, FontWeight.Medium)

@Composable fun Rule(modifier: Modifier = Modifier) = Box(modifier.fillMaxWidth().height(1.dp).background(colors.border))

@Composable fun PrimaryButton(label: String, modifier: Modifier = Modifier, enabled: Boolean = true, busy: Boolean = false, onClick: () -> Unit) {
    Box(
        modifier.clip(RoundedCornerShape(8.dp)).background(if (enabled) colors.accent else colors.accent.copy(alpha = 0.35f)).clickable(enabled && !busy, role = Role.Button, onClick = onClick).heightIn(min = 46.dp).padding(horizontal = 18.dp),
        Alignment.Center,
    ) {
        if (busy) CircularProgressIndicator(Modifier.size(20.dp), color = colors.onAccent, strokeWidth = 2.dp) else T(label, color = colors.onAccent, weight = FontWeight.Medium, lines = 1)
    }
}

/** A one-line (or growing) text box. */
@Composable fun Field(
    value: String, onChange: (String) -> Unit, hint: String, modifier: Modifier = Modifier, single: Boolean = true, keyboard: KeyboardOptions = KeyboardOptions.Default,
    icon: ImageVector? = null, focus: Boolean = false, onDone: (() -> Unit)? = null,
) {
    val requester = remember { FocusRequester() }
    if (focus) LaunchedEffect(Unit) { runCatching { requester.requestFocus() } }
    BasicTextField(
        value, onChange, modifier.focusRequester(requester), singleLine = single, textStyle = TextStyle(colors.text, 16.sp, lineHeight = 22.sp), cursorBrush = SolidColor(colors.link),
        keyboardOptions = if (onDone != null && keyboard.imeAction == ImeAction.Unspecified) keyboard.copy(imeAction = ImeAction.Done) else keyboard,
        keyboardActions = KeyboardActions(onAny = { onDone?.invoke() }),
        decorationBox = { inner ->
            Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).background(colors.hover).heightIn(min = 44.dp).padding(horizontal = 12.dp, vertical = 10.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                if (icon != null) Glyph(icon, size = 18.dp, color = colors.text3)
                Box(Modifier.weight(1f)) {
                    if (value.isEmpty()) T(hint, color = colors.text3, lines = 1)
                    inner()
                }
            }
        },
    )
}

@Composable fun Confirm(title: String, text: String, action: String, onClose: () -> Unit, onYes: () -> Unit) = AlertDialog(
    onClose, containerColor = colors.raised, tonalElevation = 0.dp, title = { T(title, size = 18, weight = FontWeight.SemiBold) }, text = { T(text, size = 15, color = colors.text2) },
    confirmButton = { TextButton({ onClose(); onYes() }) { T(action, color = colors.danger, weight = FontWeight.Medium) } },
    dismissButton = { TextButton(onClose) { T("Cancel") } },
)

@Composable fun Prompt(title: String, start: String, action: String, hint: String = "", keyboard: KeyboardOptions = KeyboardOptions.Default, allowEmpty: Boolean = false, onClose: () -> Unit, onDone: (String) -> Unit) {
    var text by remember { mutableStateOf(start) }
    val done = { if (allowEmpty || text.isNotBlank()) { onClose(); onDone(text.trim()) } }
    AlertDialog(
        onClose, containerColor = colors.raised, tonalElevation = 0.dp, title = { T(title, size = 18, weight = FontWeight.SemiBold) },
        text = { Field(text, { text = it }, hint, Modifier.fillMaxWidth(), keyboard = keyboard, focus = true, onDone = done) },
        confirmButton = { TextButton(done) { T(action, weight = FontWeight.Medium) } }, dismissButton = { TextButton(onClose) { T("Cancel", color = colors.text2) } },
    )
}

/** A screen or list with nothing to show. */
@Composable fun Empty(text: String, icon: ImageVector? = null, action: String? = null, onAction: () -> Unit = {}) {
    Column(Modifier.fillMaxWidth().padding(32.dp), Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally) {
        if (icon != null) Glyph(icon, size = 32.dp, color = colors.text3)
        T(text, size = 15, color = colors.text2, align = TextAlign.Center)
        if (action != null) PrimaryButton(action, onClick = onAction)
    }
}

@Composable fun Busy() = Box(Modifier.fillMaxSize().padding(40.dp), Alignment.TopCenter) { CircularProgressIndicator(Modifier.size(26.dp), color = colors.text3, strokeWidth = 2.5.dp) }

@Composable fun Chip(label: String, active: Boolean = false, icon: ImageVector? = null, onClick: () -> Unit) {
    Row(
        Modifier.clip(RoundedCornerShape(14.dp)).background(if (active) colors.link.copy(alpha = 0.12f) else Color.Transparent).border(1.dp, if (active) Color.Transparent else colors.border, RoundedCornerShape(14.dp))
            .clickable(onClick = onClick).padding(horizontal = 10.dp, vertical = 5.dp),
        Arrangement.spacedBy(5.dp), Alignment.CenterVertically,
    ) {
        if (icon != null) Glyph(icon, size = 14.dp, color = if (active) colors.link else colors.text2)
        T(label, size = 14, color = if (active) colors.link else colors.text2, lines = 1)
    }
}

@Composable fun Gap(size: Dp) = Spacer(Modifier.size(size).width(size))
