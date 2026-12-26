package app.qotion.core

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale

/** A calendar day (`2026-12-09`) or an instant (`2026-12-09T15:30:00.000Z`), with an optional end and time zone. */
data class DateValue(val start: String, val end: String? = null, val zone: String? = null) {
    val hasTime: Boolean get() = start.contains('T')

    fun toJson(): JsonObject = jsonOf("start" to js(start), "end" to end?.let(::js), "zone" to zone?.let(::js))

    /** The calendar day it starts on: a plain day as it is, an instant in its own zone, else in [zone]. */
    fun day(zone: ZoneId): LocalDate =
        if (hasTime) Instant.parse(start).atZone(zoneOf(this.zone) ?: zone).toLocalDate() else LocalDate.parse(start)

    fun endDay(zone: ZoneId): LocalDate? = end?.let { copy(start = it, end = null).day(zone) }
}

/** What "today", "this week" and "me" mean for the person looking. */
data class QueryContext(
    val now: Instant,
    val zone: ZoneId,
    /** 0 is Sunday, 1 is Monday. */
    val weekStart: Int = 0,
    val me: String? = null,
    val people: Map<String, String> = emptyMap(),
    val related: Map<String, String> = emptyMap(),
) {
    val today: LocalDate get() = now.atZone(zone).toLocalDate()
}

fun zoneOf(name: String?): ZoneId? = if (name.isNullOrEmpty()) null else runCatching { ZoneId.of(name) }.getOrNull()

private val DAY = Regex("""\d{4}-\d{2}-\d{2}""")
private val INSTANT = Regex("""\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z""")
private val CANONICAL = DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT).withZone(ZoneOffset.UTC)

fun instantText(instant: Instant): String = CANONICAL.format(instant)

private fun point(raw: String?): String? = when {
    raw == null -> null
    DAY.matches(raw) -> raw.takeIf { runCatching { LocalDate.parse(it) }.isSuccess }
    INSTANT.matches(raw) -> runCatching { instantText(Instant.parse(if (raw.length == 17) raw.dropLast(1) + ":00Z" else raw)) }.getOrNull()
    else -> null
}

/** Reads a stored date; null when it is not one. An unknown time zone is left out. */
fun parseDateValue(raw: JsonElement?): DateValue? {
    val doc = raw.obj ?: return null
    val start = point(doc["start"].str) ?: return null
    val rawEnd = doc["end"]
    val end = point(rawEnd.str)
    if (rawEnd != null && end == null) return null
    if (end != null && (end.contains('T') != start.contains('T') || end < start)) return null
    val rawZone = doc["zone"]
    if (rawZone != null && rawZone.str == null) return null
    val zone = rawZone.str?.takeIf { zoneOf(it) != null }
    if (zone != null && !start.contains('T')) return null
    return DateValue(start, end, zone)
}

enum class RelativeDay(val key: String) {
    Today("today"), Tomorrow("tomorrow"), Yesterday("yesterday"), WeekAgo("one_week_ago"), WeekFromNow("one_week_from_now"),
    MonthAgo("one_month_ago"), MonthFromNow("one_month_from_now");

    val label: String get() = words(key)

    fun resolve(today: LocalDate): LocalDate = when (this) {
        Today -> today
        Tomorrow -> today.plusDays(1)
        Yesterday -> today.minusDays(1)
        WeekAgo -> today.minusDays(7)
        WeekFromNow -> today.plusDays(7)
        MonthAgo -> today.minusMonths(1)
        MonthFromNow -> today.plusMonths(1)
    }

    companion object { fun of(key: String?) = entries.find { it.key == key } }
}

enum class RelativeRange(val key: String) {
    ThisWeek("this_week"), PastWeek("past_week"), NextWeek("next_week"), ThisMonth("this_month"), PastMonth("past_month"), NextMonth("next_month");

    val label: String get() = words(key)

    fun resolve(ctx: QueryContext): ClosedRange<LocalDate> {
        val today = ctx.today
        return when (this) {
            ThisWeek -> weekStart(today, ctx.weekStart).let { it..it.plusDays(6) }
            PastWeek -> today.minusDays(7)..today
            NextWeek -> today..today.plusDays(7)
            ThisMonth -> today.withDayOfMonth(1).let { it..it.plusMonths(1).minusDays(1) }
            PastMonth -> today.minusMonths(1)..today
            NextMonth -> today..today.plusMonths(1)
        }
    }

    companion object { fun of(key: String?) = entries.find { it.key == key } }
}

fun weekStart(day: LocalDate, startsOn: Int): LocalDate = day.minusDays(((day.dayOfWeek.value % 7 - startsOn + 7) % 7).toLong())

/** "one_week_ago" becomes "One week ago". */
fun words(key: String): String = key.replace('_', ' ').replaceFirstChar { it.uppercase() }

private val LONG_DAY = DateTimeFormatter.ofPattern("MMMM d, uuuu", Locale.US)
private val SHORT_DAY = DateTimeFormatter.ofPattern("MMM d", Locale.US)
private val MEDIUM_DAY = DateTimeFormatter.ofPattern("MMM d, uuuu", Locale.US)
private val TIME = DateTimeFormatter.ofPattern("h:mm a", Locale.US)

private fun formatPoint(raw: String, zone: ZoneId, format: DateTimeFormatter): String {
    if (!raw.contains('T')) return format.format(LocalDate.parse(raw))
    val local = Instant.parse(raw).atZone(zone)
    return "${format.format(local)} ${TIME.format(local)}"
}

private fun formatWith(value: DateValue, zone: ZoneId, format: DateTimeFormatter): String {
    val own = zoneOf(value.zone) ?: zone
    val start = formatPoint(value.start, own, format)
    return if (value.end == null) start else "$start → ${formatPoint(value.end, own, format)}"
}

/** "December 9, 2026", plus " 3:30 PM" for an instant. */
fun formatDate(value: DateValue?, zone: ZoneId): String = value?.let { formatWith(it, zone, LONG_DAY) }.orEmpty()

/** "Dec 9, 2026", for cells and cards. */
fun formatDateMedium(value: DateValue?, zone: ZoneId): String = value?.let { formatWith(it, zone, MEDIUM_DAY) }.orEmpty()

fun formatDay(day: LocalDate): String = SHORT_DAY.format(day)

/** "Just now", "5m ago", "3h ago", "Yesterday", then the day. */
fun formatAgo(at: String, now: Instant, zone: ZoneId): String {
    val then = runCatching { Instant.parse(at) }.getOrNull() ?: return ""
    val minutes = java.time.Duration.between(then, now).toMinutes()
    val day = then.atZone(zone).toLocalDate()
    val today = now.atZone(zone).toLocalDate()
    return when {
        minutes < 1 -> "Just now"
        minutes < 60 -> "${minutes}m ago"
        day == today -> "${minutes / 60}h ago"
        day == today.minusDays(1) -> "Yesterday"
        day.year == today.year -> SHORT_DAY.format(day)
        else -> MEDIUM_DAY.format(day)
    }
}

/** The instant at which clocks in [zone] show this day and time. */
fun zonedInstant(day: LocalDate, hour: Int, minute: Int, zone: ZoneId): String =
    instantText(LocalDateTime.of(day.year, day.month, day.dayOfMonth, hour, minute).atZone(zone).toInstant())
