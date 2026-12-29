package app.qotion.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import java.math.BigDecimal
import kotlin.math.abs

/** The app's JSON settings: newer servers may send members this version does not know. */
val AppJson = Json { ignoreUnknownKeys = true; explicitNulls = false; encodeDefaults = true; coerceInputValues = true }

/** JSON null and "not there" are the same empty value. */
fun JsonElement?.orNull(): JsonElement? = if (this == null || this is JsonNull) null else this
val JsonElement?.str: String? get() = (this as? JsonPrimitive)?.takeIf { it.isString }?.content
val JsonElement?.num: Double? get() = (this as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull
val JsonElement?.bool: Boolean? get() = (this as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
val JsonElement?.list: List<JsonElement>? get() = this as? JsonArray
val JsonElement?.obj: JsonObject? get() = this as? JsonObject
val JsonElement?.strings: List<String> get() = list?.mapNotNull { it.str }.orEmpty()

/** A copy with these members set; a null value removes the member. Members not named stay as they are. */
fun JsonObject.with(vararg changes: Pair<String, JsonElement?>): JsonObject {
    val out = LinkedHashMap(this)
    for ((key, value) in changes) if (value == null) out.remove(key) else out[key] = value
    return JsonObject(out)
}

fun jsonOf(vararg members: Pair<String, JsonElement?>): JsonObject = JsonObject(emptyMap()).with(*members)
fun js(value: String): JsonElement = JsonPrimitive(value)
fun js(value: Boolean): JsonElement = JsonPrimitive(value)
fun js(values: Iterable<String>): JsonElement = JsonArray(values.map { JsonPrimitive(it) })
fun js(value: Double): JsonElement =
    if (value % 1.0 == 0.0 && abs(value) < 1e15) JsonPrimitive(value.toLong()) else JsonPrimitive(value)

/** A number the way the web app writes it: 5, 0.1, 1e+21. */
fun numberText(n: Double): String {
    if (n.isNaN()) return "NaN"
    if (n.isInfinite()) return if (n > 0) "Infinity" else "-Infinity"
    if (n == 0.0) return "0"
    val size = abs(n)
    if (size >= 1e-6 && size < 1e21) return BigDecimal(n.toString()).stripTrailingZeros().toPlainString()
    val digits = BigDecimal(n.toString()).stripTrailingZeros()
    val plain = digits.unscaledValue().abs().toString()
    val exponent = plain.length - 1 - digits.scale()
    val mantissa = if (plain.length == 1) plain else "${plain[0]}.${plain.drop(1)}"
    return (if (n < 0) "-" else "") + mantissa + "e" + (if (exponent < 0) "-" else "+") + abs(exponent)
}
