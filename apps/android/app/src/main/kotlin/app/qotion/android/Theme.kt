package app.qotion.android

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.text.selection.LocalTextSelectionColors
import androidx.compose.foundation.text.selection.TextSelectionColors
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

/** How one option colour looks: its pill, its dot and its board column. */
@Immutable data class Tint(val pill: Color, val onPill: Color, val dot: Color, val column: Color)

/** Qotion's colours (apps/web/src/styles/tokens*.css). */
@Immutable data class Colors(
    val dark: Boolean, val text: Color, val text2: Color, val text3: Color, val bg: Color, val sidebar: Color, val raised: Color, val border: Color,
    val hover: Color, val accent: Color, val onAccent: Color, val link: Color, val danger: Color, val badge: Color,
    val tints: Map<String, Tint>, val inkText: Map<String, Color>, val inkBack: Map<String, Color>,
) {
    fun tint(name: String?): Tint = tints[name] ?: tints.getValue("default")
}

private fun inks(vararg pairs: Pair<String, Long>) = pairs.associate { (k, v) -> k to Color(v or 0xFF000000) }
private val lightTints = mapOf(
    "default" to Tint(Color(0x14544831), Color(0xFF32302C), Color(0xFF91918E), Color(0xFFF9F8F7)),
    "gray" to Tint(Color(0xFFE3E2E0), Color(0xFF32302C), Color(0xFF91918E), Color(0xFFF8F8F7)),
    "brown" to Tint(Color(0xFFEEE0DA), Color(0xFF442A1E), Color(0xFF9F6B53), Color(0xFFFAF6F5)),
    "orange" to Tint(Color(0xFFFADEC9), Color(0xFF49290E), Color(0xFFD9730D), Color(0xFFFCF6F0)),
    "yellow" to Tint(Color(0xFFFDECC8), Color(0xFF402C1B), Color(0xFFCB912F), Color(0xFFFAF7ED)),
    "green" to Tint(Color(0xFFDBEDDB), Color(0xFF1C3829), Color(0xFF448361), Color(0xFFF4F8F3)),
    "blue" to Tint(Color(0xFFD3E5EF), Color(0xFF183347), Color(0xFF337EA9), Color(0xFFF1F8FB)),
    "purple" to Tint(Color(0xFFE8DEEE), Color(0xFF412454), Color(0xFF9065B0), Color(0xFFF9F6FC)),
    "pink" to Tint(Color(0xFFF5E0E9), Color(0xFF4C2337), Color(0xFFC14C8A), Color(0xFFFBF5F8)),
    "red" to Tint(Color(0xFFFFE2DD), Color(0xFF5D1715), Color(0xFFD44C47), Color(0xFFFDF5F3)),
)
private val darkTints = mapOf(
    "default" to Tint(Color(0x1AFFFFFF), Color(0xCFFFFFFF), Color(0xFF8C8C8C), Color(0xFF252525)),
    "gray" to Tint(Color(0xFF454545), Color(0xCFFFFFFF), Color(0xFF8C8C8C), Color(0xFF2B2B2B)),
    "brown" to Tint(Color(0xFF563F34), Color(0xCFFFFFFF), Color(0xFFAF816A), Color(0xFF2F2A28)),
    "orange" to Tint(Color(0xFF6F4120), Color(0xCFFFFFFF), Color(0xFFE77423), Color(0xFF322A25)),
    "yellow" to Tint(Color(0xFF6E551C), Color(0xCFFFFFFF), Color(0xFFD4A435), Color(0xFF322E25)),
    "green" to Tint(Color(0xFF2D5339), Color(0xCFFFFFFF), Color(0xFF4DB26F), Color(0xFF252D27)),
    "blue" to Tint(Color(0xFF23455C), Color(0xCFFFFFFF), Color(0xFF4190C8), Color(0xFF232A2F)),
    "purple" to Tint(Color(0xFF4B325D), Color(0xCFFFFFFF), Color(0xFFA070C2), Color(0xFF2C2631)),
    "pink" to Tint(Color(0xFF642B47), Color(0xCFFFFFFF), Color(0xFFCF5994), Color(0xFF31262B)),
    "red" to Tint(Color(0xFF682D27), Color(0xCFFFFFFF), Color(0xFFDA5A4E), Color(0xFF312726)),
)
// The editor's text and highlight colours are BlockNote's.
private val lightInk = inks("gray" to 0x9b9a97, "brown" to 0x64473a, "red" to 0xe03e3e, "orange" to 0xd9730d, "yellow" to 0xdfab01, "green" to 0x4d6461, "blue" to 0x0b6e99, "purple" to 0x6940a5, "pink" to 0xad1a72)
private val lightBack = inks("gray" to 0xebeced, "brown" to 0xe9e5e3, "red" to 0xfbe4e4, "orange" to 0xf6e9d9, "yellow" to 0xfbf3db, "green" to 0xddedea, "blue" to 0xddebf1, "purple" to 0xeae4f2, "pink" to 0xf4dfeb)
private val darkInk = inks("gray" to 0xbebdb8, "brown" to 0xb98d78, "red" to 0xec6b6b, "orange" to 0xe3790d, "yellow" to 0xdfab01, "green" to 0x7fa39e, "blue" to 0x3aa5d6, "purple" to 0xa27be6, "pink" to 0xe0529f)
private val darkBack = inks("gray" to 0x9b9a97, "brown" to 0x64473a, "red" to 0xbe3434, "orange" to 0xb7600a, "yellow" to 0xb58b00, "green" to 0x4d6461, "blue" to 0x0b6e99, "purple" to 0x6940a5, "pink" to 0xad1a72)
    .mapValues { it.value.copy(alpha = 0.45f) }

val LightColors = Colors(
    dark = false, text = Color(0xFF2C2C2B), text2 = Color(0xA637352F), text3 = Color(0x7337352F), bg = Color.White, sidebar = Color(0xFFF7F7F5), raised = Color.White,
    border = Color(0xFFE9E9E7), hover = Color(0x0F37352F), accent = Color(0xFF333333), onAccent = Color.White, link = Color(0xFF2383E2), danger = Color(0xFFC43E3A), badge = Color(0xFFEB5757),
    tints = lightTints, inkText = lightInk, inkBack = lightBack,
)
val DarkColors = Colors(
    dark = true, text = Color(0xFFF0EFED), text2 = Color(0x99FFFFFF), text3 = Color(0xFF7D7A75), bg = Color(0xFF191919), sidebar = Color(0xFF202020), raised = Color(0xFF252525),
    border = Color(0xFF2F2F2F), hover = Color(0x14FFFFFF), accent = Color(0xFFD9D9D9), onAccent = Color(0xFF191919), link = Color(0xFF5E9FE8), danger = Color(0xFFE9716B), badge = Color(0xFFEB5757),
    tints = darkTints, inkText = darkInk, inkBack = darkBack,
)

private val LocalColors = staticCompositionLocalOf { LightColors }
val colors: Colors @Composable get() = LocalColors.current

@Composable fun QotionTheme(choice: String = "system", content: @Composable () -> Unit) {
    val dark = when (choice) { "light" -> false; "dark" -> true; else -> isSystemInDarkTheme() }
    val c = if (dark) DarkColors else LightColors
    val base = if (dark) darkColorScheme() else lightColorScheme()
    val scheme = base.copy(
        primary = c.accent, onPrimary = c.onAccent, secondary = c.accent, onSecondary = c.onAccent, tertiary = c.accent, primaryContainer = c.hover, onPrimaryContainer = c.text,
        secondaryContainer = if (dark) Color(0xFF3A3A3A) else Color(0xFFEAEAE8), onSecondaryContainer = c.text, background = c.bg, onBackground = c.text, surface = c.bg, onSurface = c.text, surfaceVariant = c.sidebar, onSurfaceVariant = c.text2,
        surfaceContainerLowest = c.bg, surfaceContainerLow = c.raised, surfaceContainer = c.raised, surfaceContainerHigh = c.raised, surfaceContainerHighest = c.sidebar,
        outline = c.text3, outlineVariant = c.border, error = c.danger, surfaceTint = c.bg, inverseSurface = c.text, inverseOnSurface = c.bg,
    )
    MaterialTheme(colorScheme = scheme) { CompositionLocalProvider(LocalColors provides c, LocalTextSelectionColors provides TextSelectionColors(c.link, c.link.copy(alpha = 0.28f)), content = content) }
}

internal fun icon(name: String, width: Float, height: Float, stroke: Float, vararg shapes: Pair<String, Boolean>): ImageVector {
    val scale = 20f / maxOf(width, height)
    return ImageVector.Builder(name, (width * scale).dp, (height * scale).dp, width, height).apply {
        for ((path, filled) in shapes) addPath(
            addPathNodes(path), fill = if (filled) SolidColor(Color.Black) else null, stroke = if (filled) null else SolidColor(Color.Black),
            strokeLineWidth = stroke, strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round,
        )
    }.build()
}

private fun gradient(from: Long, to: Long): Brush = Brush.linearGradient(listOf(Color(from or 0xFF000000), Color(to or 0xFF000000)))
private fun flat(color: Long): Brush = SolidColor(Color(color or 0xFF000000))

/** Built-in page covers (apps/web/src/common/ui/cover/coverGallery.ts). */
val COVERS: Map<String, Brush> = linkedMapOf(
    "red" to flat(0xe16259), "yellow" to flat(0xe9b949), "blue" to flat(0x4a90c2), "green" to flat(0x5b9a78), "beige" to flat(0xe3d5c3),
    "sunset" to gradient(0xf6a35b, 0xd9577e), "ocean" to gradient(0x2b5876, 0x4e97c9), "meadow" to gradient(0xa8c66c, 0x3f8f6b), "dusk" to gradient(0x41366b, 0xa36fa8),
    "peach" to gradient(0xffd3a5, 0xfd8e8e), "mist" to gradient(0xcfd9df, 0x8fa4b3), "night" to gradient(0x141e30, 0x35577d),
)
