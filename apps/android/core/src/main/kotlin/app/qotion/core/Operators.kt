package app.qotion.core

import kotlinx.serialization.json.JsonObject

/** The conditions of a filter rule: which ones a property takes, how they read and what they start with. */
object Operators {
    private val STRING = listOf("string_is", "string_is_not", "string_contains", "string_does_not_contain", "string_starts_with", "string_ends_with")
    private val NUMBER = listOf(
        "number_equals", "number_does_not_equal", "number_greater_than", "number_greater_than_or_equal_to", "number_less_than", "number_less_than_or_equal_to",
    )
    private val DATE = listOf("date_is", "date_is_before", "date_is_after", "date_is_on_or_before", "date_is_on_or_after", "date_is_within")
    private val EMPTY = listOf("is_empty", "is_not_empty")
    private val PERSON = listOf("person_is", "person_is_not")
    private val RELATION = listOf("relation_contains", "relation_does_not_contain")
    private val ENUM = listOf("enum_is", "enum_is_not")
    private val STATUS = listOf("status_is", "status_is_not", "status_is_group")
    private val CHECKBOX = listOf("checkbox_is", "checkbox_is_not")
    val known: Set<String> = (STRING + NUMBER + DATE + EMPTY + PERSON + RELATION + ENUM + STATUS + CHECKBOX).toSet()

    private val LABELS = mapOf(
        "string_is" to "is", "string_is_not" to "is not", "string_contains" to "contains", "string_does_not_contain" to "does not contain",
        "string_starts_with" to "starts with", "string_ends_with" to "ends with", "number_equals" to "=", "number_does_not_equal" to "≠",
        "number_greater_than" to ">", "number_greater_than_or_equal_to" to "≥", "number_less_than" to "<", "number_less_than_or_equal_to" to "≤",
        "date_is" to "is", "date_is_before" to "is before", "date_is_after" to "is after", "date_is_on_or_before" to "is on or before",
        "date_is_on_or_after" to "is on or after", "date_is_within" to "is within", "enum_is" to "is", "enum_is_not" to "is not",
        "status_is" to "is", "status_is_not" to "is not", "status_is_group" to "is in group", "checkbox_is" to "is", "checkbox_is_not" to "is not",
        "person_is" to "is", "person_is_not" to "is not", "relation_contains" to "contains", "relation_does_not_contain" to "does not contain",
        "is_empty" to "is empty", "is_not_empty" to "is not empty",
    )

    fun label(def: PropertyDef, op: String): String =
        if (def.type == PropertyType.Person && op in PERSON) (if (op == "person_is") "contains" else "does not contain") else LABELS[op] ?: words(op)

    fun forProperty(def: PropertyDef, schema: Schema): List<String> = when (def.type) {
        PropertyType.Title, PropertyType.Text, PropertyType.Url, PropertyType.Email, PropertyType.Phone -> STRING + EMPTY
        PropertyType.Number -> NUMBER + EMPTY
        PropertyType.Select, PropertyType.MultiSelect -> ENUM + EMPTY
        PropertyType.Status -> STATUS + EMPTY
        PropertyType.Date -> DATE + EMPTY
        PropertyType.Checkbox -> CHECKBOX
        PropertyType.Files -> EMPTY
        PropertyType.CreatedTime, PropertyType.LastEditedTime -> DATE
        PropertyType.CreatedBy, PropertyType.LastEditedBy -> PERSON
        PropertyType.Person -> PERSON + EMPTY
        PropertyType.Relation -> RELATION + EMPTY
        PropertyType.Rollup -> when (rollupKind(def.rollupFunction)) {
            "date" -> DATE + EMPTY
            "list" -> listOf("string_contains", "string_does_not_contain") + EMPTY
            else -> NUMBER + EMPTY
        }
        PropertyType.Formula -> when (resultKind(def, schema, setOf(def.id))) {
            PropertyType.Text -> STRING + EMPTY
            PropertyType.Checkbox -> CHECKBOX
            else -> NUMBER + EMPTY
        }
        PropertyType.Unknown -> emptyList()
    }

    /** What kind of value an operator takes; null for none. */
    fun valueKind(op: String): String? = when {
        op in EMPTY -> null
        op == "date_is_within" -> "range"
        op in DATE -> "date"
        op == "status_is_group" -> "status_group"
        op in ENUM || op in STATUS -> "option"
        op in NUMBER -> "number"
        op in PERSON -> "person"
        op in RELATION -> "row"
        op in CHECKBOX -> "checkbox"
        else -> "text"
    }

    private fun startValue(op: String): JsonObject? = when (valueKind(op)) {
        "checkbox" -> jsonOf("type" to js("exact"), "value" to js(true))
        "text" -> jsonOf("type" to js("exact"), "value" to js(""))
        "range" -> jsonOf("type" to js("range"), "value" to js("this_week"))
        else -> null
    }

    /** A new rule with the first condition the property takes. Text starts on "contains". */
    fun freshRule(def: PropertyDef, schema: Schema): Filter.Rule {
        val ops = forProperty(def, schema)
        val op = if (def.type != PropertyType.Formula && "string_contains" in ops) "string_contains" else ops.firstOrNull() ?: "is_empty"
        return Filter.Rule(def.id, op, startValue(op))
    }

    /** The rule with another condition; its value stays when the new condition takes the same kind. */
    fun retarget(rule: Filter.Rule, op: String): Filter.Rule =
        rule.copy(operator = op, value = if (rule.value != null && valueKind(op) == valueKind(rule.operator)) rule.value else startValue(op))

    private fun resultKind(def: PropertyDef, schema: Schema, seen: Set<String>): PropertyType {
        val node = runCatching { parseFormula(def.expression) }.getOrNull() ?: return PropertyType.Number
        return resultKind(node, schema, seen)
    }

    private fun resultKind(node: Formula, schema: Schema, seen: Set<String>): PropertyType = when (node) {
        is Formula.Literal -> if (node.value is String) PropertyType.Text else PropertyType.Number
        is Formula.Negate -> PropertyType.Number
        is Formula.Binary -> when {
            node.op !in "+-*/" -> PropertyType.Checkbox
            node.op == "+" && (resultKind(node.left, schema, seen) == PropertyType.Text || resultKind(node.right, schema, seen) == PropertyType.Text) -> PropertyType.Text
            else -> PropertyType.Number
        }
        is Formula.Call -> when (node.name) {
            "empty" -> PropertyType.Checkbox
            "if" -> resultKind(if (node.args[1] == Formula.Literal(null)) node.args.getOrElse(2) { node.args[1] } else node.args[1], schema, seen)
            else -> PropertyType.Number
        }
        is Formula.Prop -> {
            val def = schema[node.id]
            when {
                def == null || node.id in seen -> PropertyType.Number
                def.type == PropertyType.Formula -> resultKind(def, schema, seen + node.id)
                def.type == PropertyType.Number || def.type == PropertyType.Checkbox -> def.type
                else -> PropertyType.Text
            }
        }
    }
}

fun rollupKind(function: String): String = when (function) {
    "show_original", "show_unique" -> "list"
    "earliest_date", "latest_date" -> "date"
    else -> "number"
}

/** What a rollup can calculate, by name. */
val ROLLUPS: Map<String, String> = linkedMapOf(
    "show_original" to "Show original", "show_unique" to "Show unique values", "count_all" to "Count all", "count_values" to "Count values", "count_unique" to "Count unique values",
    "count_empty" to "Count empty", "count_not_empty" to "Count not empty", "percent_empty" to "Percent empty", "percent_not_empty" to "Percent not empty", "checked" to "Checked",
    "unchecked" to "Unchecked", "percent_checked" to "Percent checked", "sum" to "Sum", "average" to "Average", "median" to "Median", "min" to "Min", "max" to "Max", "range" to "Range",
    "earliest_date" to "Earliest date", "latest_date" to "Latest date", "date_range" to "Date range",
)

/** The calculations that fit a property of the linked database. */
fun rollupFunctionsFor(type: PropertyType): List<String> {
    val always = ROLLUPS.keys.take(9)
    return when (type) {
        PropertyType.Relation, PropertyType.Rollup, PropertyType.Unknown -> emptyList()
        PropertyType.Number, PropertyType.Formula -> always + listOf("sum", "average", "median", "min", "max", "range")
        PropertyType.Date, PropertyType.CreatedTime, PropertyType.LastEditedTime -> always + listOf("earliest_date", "latest_date", "date_range")
        PropertyType.Checkbox -> always + listOf("checked", "unchecked", "percent_checked")
        else -> always
    }
}
