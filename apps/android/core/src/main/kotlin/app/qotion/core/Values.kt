package app.qotion.core

import kotlinx.serialization.json.JsonElement
import java.math.BigDecimal
import java.math.MathContext
import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.time.ZoneId
import java.util.Locale
import kotlin.math.round

/** Names of what values refer to: members and linked pages. */
data class Names(val people: Map<String, String> = emptyMap(), val related: Map<String, String> = emptyMap())

private fun startOf(v: JsonElement?): String = parseDateValue(v)?.start ?: v.obj?.get("start").str.orEmpty()
private fun tidy(n: Double): Double = if (n.isFinite()) BigDecimal(n).round(MathContext(12)).toDouble() else n

/** The plain value behind a rollup: a number (a percentage as 0 to 100), a date, the list as text, or null. */
fun rollupPlain(v: JsonElement?): JsonElement? {
    val r = v.obj ?: return null
    return when (r["kind"].str) {
        "number" -> r["value"].num?.let { js(tidy(if (r["format"].str == "percent") it * 100 else it)) }
        "date" -> r["value"].orNull()
        "list" -> r["items"].strings.takeIf { it.isNotEmpty() }?.let { js(it.joinToString(", ")) }
        else -> null
    }
}

fun isEmptyValue(def: PropertyDef, value: JsonElement?): Boolean {
    val v = value.orNull() ?: return true
    return when (def.type) {
        PropertyType.Title, PropertyType.Text -> plainText(v).isEmpty()
        PropertyType.Number -> v.num == null
        PropertyType.Select, PropertyType.Status, PropertyType.Email, PropertyType.Phone, PropertyType.Url,
        PropertyType.CreatedBy, PropertyType.LastEditedBy -> v.str.isNullOrEmpty()
        PropertyType.MultiSelect -> v.list.isNullOrEmpty()
        PropertyType.Date, PropertyType.CreatedTime, PropertyType.LastEditedTime -> v.obj?.get("start").str.isNullOrEmpty()
        PropertyType.Checkbox -> v.bool == null
        PropertyType.Files -> filesOf(v).isEmpty()
        PropertyType.Person, PropertyType.Relation -> v.strings.isEmpty()
        PropertyType.Formula -> v.str == ""
        PropertyType.Rollup -> rollupPlain(v) == null
        PropertyType.Unknown -> true
    }
}

/** How text sorts: ignoring case, with numbers inside it by size. The app sets the phone's own ordering here. */
@Volatile
var textOrder: Comparator<String> = Comparator(::compareBySimpleRules)

fun compareText(a: String, b: String): Int = textOrder.compare(a.lowercase(), b.lowercase())

private val ACCENTS = Regex("\\p{Mn}+")

/** Spaces first, then punctuation, digits and letters, as in the web app. */
private fun rank(c: Char): Int = when {
    c.isWhitespace() -> 0
    c.isDigit() -> 2
    c.isLetter() -> 3
    else -> 1
}

private fun compareBySimpleRules(a: String, b: String): Int {
    val x = java.text.Normalizer.normalize(a, java.text.Normalizer.Form.NFD).replace(ACCENTS, "")
    val y = java.text.Normalizer.normalize(b, java.text.Normalizer.Form.NFD).replace(ACCENTS, "")
    var i = 0
    var j = 0
    while (i < x.length && j < y.length) {
        if (x[i] in '0'..'9' && y[j] in '0'..'9') {
            val m = x.substring(i).takeWhile { it in '0'..'9' }
            val n = y.substring(j).takeWhile { it in '0'..'9' }
            val order = m.toBigInteger().compareTo(n.toBigInteger())
            if (order != 0) return order
            i += m.length
            j += n.length
        } else {
            val order = rank(x[i]).compareTo(rank(y[j])).takeIf { it != 0 } ?: x[i].compareTo(y[j])
            if (order != 0) return order
            i++
            j++
        }
    }
    return (x.length - i).compareTo(y.length - j).takeIf { it != 0 } ?: a.compareTo(b)
}

private fun comparePeople(a: String?, b: String?, names: Names): Int {
    val x = names.people[a]
    val y = names.people[b]
    return when {
        x != null && y != null -> compareText(x, y).takeIf { it != 0 } ?: compareText(a.orEmpty(), b.orEmpty())
        x != null -> -1
        y != null -> 1
        else -> compareText(a.orEmpty(), b.orEmpty())
    }
}

private fun compareRelations(a: List<String>, b: List<String>, names: Names): Int {
    val x = a.firstNotNullOfOrNull(names.related::get)
    val y = b.firstNotNullOfOrNull(names.related::get)
    return when {
        x != null && y != null -> compareText(x, y).takeIf { it != 0 } ?: a.size.compareTo(b.size)
        x != null -> -1
        y != null -> 1
        else -> a.size.compareTo(b.size)
    }
}

/** A formula or rollup result as text. */
private fun scalarText(v: JsonElement?): String = v.str ?: v.num?.let(::numberText) ?: v.bool?.toString() ?: plainText(v)

/** Compares two values that are not empty. */
private fun compareFilled(def: PropertyDef, a: JsonElement?, b: JsonElement?, names: Names): Int {
    fun rank(id: String?): Int = def.options.indexOfFirst { it.id == id }.let { if (it < 0) Int.MAX_VALUE else it }
    return when (def.type) {
        PropertyType.Number -> (a.num ?: 0.0).compareTo(b.num ?: 0.0)
        PropertyType.Checkbox -> (a.bool == true).compareTo(b.bool == true)
        PropertyType.Select, PropertyType.Status -> rank(a.str).compareTo(rank(b.str))
        PropertyType.MultiSelect -> {
            val x = a.strings.map(::rank)
            val y = b.strings.map(::rank)
            x.zip(y).firstOrNull { it.first != it.second }?.let { it.first.compareTo(it.second) } ?: x.size.compareTo(y.size)
        }
        PropertyType.Date, PropertyType.CreatedTime, PropertyType.LastEditedTime -> startOf(a).compareTo(startOf(b))
        PropertyType.Files -> compareText(filesOf(a).joinToString(", ") { it.name }, filesOf(b).joinToString(", ") { it.name })
        PropertyType.Formula -> when {
            a.num != null && b.num != null -> a.num!!.compareTo(b.num!!)
            a.bool != null && b.bool != null -> a.bool!!.compareTo(b.bool!!)
            else -> compareText(scalarText(a), scalarText(b))
        }
        PropertyType.CreatedBy, PropertyType.LastEditedBy -> comparePeople(a.str, b.str, names)
        PropertyType.Person -> comparePeople(a.strings.firstOrNull(), b.strings.firstOrNull(), names).takeIf { it != 0 } ?: a.strings.size.compareTo(b.strings.size)
        PropertyType.Relation -> compareRelations(a.strings, b.strings, names)
        PropertyType.Rollup -> {
            val x = rollupPlain(a)
            val y = rollupPlain(b)
            when {
                x.num != null && y.num != null -> x.num!!.compareTo(y.num!!)
                x.obj != null && y.obj != null -> startOf(x).compareTo(startOf(y))
                else -> compareText(scalarText(x), scalarText(y))
            }
        }
        PropertyType.Unknown -> 0
        else -> compareText(plainText(a), plainText(b))
    }
}

/** Sort order of two values. Empty values come last whichever way the sort goes. */
fun compareValues(def: PropertyDef, a: JsonElement?, b: JsonElement?, names: Names, descending: Boolean = false): Int {
    val noA = isEmptyValue(def, a)
    val noB = isEmptyValue(def, b)
    return when {
        noA && noB -> 0
        noA -> 1
        noB -> -1
        else -> compareFilled(def, a, b, names).let { if (descending) -it else it }
    }
}

private fun commas(n: Double): String = DecimalFormat("#,##0.###", DecimalFormatSymbols(Locale.US)).apply { roundingMode = java.math.RoundingMode.HALF_EVEN }.format(n)

private fun rollupText(v: JsonElement?, zone: ZoneId): String {
    val r = v.obj ?: return ""
    return when (r["kind"].str) {
        "list" -> r["items"].strings.joinToString(", ")
        "date" -> formatDate(parseDateValue(r["value"]), zone)
        "number" -> {
            val n = r["value"].num ?: return ""
            when (r["format"].str) {
                "percent" -> numberText(round(n * 10_000) / 100) + "%"
                "number_with_commas" -> commas(n)
                else -> numberText(tidy(n))
            }
        }
        else -> ""
    }
}

/** A value as text, the way a table cell shows it. */
fun formatValue(def: PropertyDef, value: JsonElement?, zone: ZoneId, names: Names = Names()): String {
    val v = value.orNull() ?: return ""
    return when (def.type) {
        PropertyType.Title, PropertyType.Text -> plainText(v)
        PropertyType.Number -> v.num?.let {
            when (def.numberFormat) { "number_with_commas" -> commas(it); "percent" -> numberText(it) + "%"; else -> numberText(it) }
        }.orEmpty()
        PropertyType.Select, PropertyType.Status -> def.option(v.str)?.name.orEmpty()
        PropertyType.MultiSelect -> def.picked(v).joinToString(", ") { it.name }
        PropertyType.Email, PropertyType.Phone, PropertyType.Url -> v.str.orEmpty()
        PropertyType.Checkbox -> if (v.bool == true) "✓" else ""
        PropertyType.Date, PropertyType.CreatedTime, PropertyType.LastEditedTime -> formatDate(parseDateValue(v), zone)
        PropertyType.Files -> filesOf(v).joinToString(", ") { it.name }
        PropertyType.Formula -> scalarText(v)
        PropertyType.CreatedBy, PropertyType.LastEditedBy -> if (v.str.isNullOrEmpty()) "" else names.people[v.str] ?: "Unknown user"
        PropertyType.Person -> v.strings.joinToString(", ") { names.people[it] ?: "Unknown user" }
        PropertyType.Relation -> v.strings.mapNotNull(names.related::get).joinToString(", ")
        PropertyType.Rollup -> rollupText(v, zone)
        PropertyType.Unknown -> ""
    }
}

private val NUMBER_INPUT = Regex("""-?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?(e[+-]?\d+)?""", RegexOption.IGNORE_CASE)

/** The number a person typed, or null when it is not one. A percent column also takes "50%". */
fun parseNumberInput(text: String, format: String): Double? {
    var digits = text.trim()
    if (format == "percent" && digits.endsWith("%")) digits = digits.dropLast(1).trimEnd()
    if (!NUMBER_INPUT.matches(digits)) return null
    return digits.replace(",", "").toDouble().takeIf { it.isFinite() }?.let { if (it == 0.0) 0.0 else it }
}
