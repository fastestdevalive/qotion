package app.qotion.core

import kotlin.math.abs
import kotlin.math.floor

private const val MAX_LENGTH = 1000
private const val MAX_DEPTH = 32
private const val MAX_NODES = 500
private const val MAX_STEPS = 10_000

class FormulaException(message: String) : Exception(message)

private fun fail(message: String): Nothing = throw FormulaException(message)

/** A formula's result or input: a Double, a String, a Boolean or null. */
typealias FormulaValue = Any?

sealed interface Formula {
    data class Literal(val value: FormulaValue) : Formula
    data class Prop(val id: String) : Formula
    data class Call(val name: String, val args: List<Formula>) : Formula
    data class Binary(val op: String, val left: Formula, val right: Formula) : Formula
    data class Negate(val of: Formula) : Formula
}

internal sealed interface Token {
    val start: Int
    val end: Int

    data class Num(val value: Double, override val start: Int, override val end: Int) : Token
    data class Str(val value: String, override val start: Int, override val end: Int) : Token
    data class Id(val value: String, override val start: Int, override val end: Int) : Token
    data class Op(val value: String, override val start: Int, override val end: Int) : Token
}

internal fun tokenize(src: String): List<Token> {
    if (src.length > MAX_LENGTH) fail("The formula is longer than $MAX_LENGTH characters")
    val out = ArrayList<Token>()
    var i = 0
    while (i < src.length) {
        val c = src[i]
        val start = i
        when {
            c.isWhitespace() || c == '\uFEFF' -> i++
            c in '0'..'9' || c == '.' -> {
                while (i < src.length && (src[i] in '0'..'9' || src[i] == '.')) i++
                val raw = src.substring(start, i)
                if (raw == "." || raw.count { it == '.' } > 1) fail("\"$raw\" is not a number")
                out += Token.Num(raw.toDouble(), start, i)
            }
            c == '"' -> {
                val text = StringBuilder()
                i++
                while (true) {
                    val ch = src.getOrNull(i) ?: fail("A quote is not closed")
                    if (ch == '"') break
                    if (ch == '\\') text.append(src.getOrNull(++i) ?: fail("A quote is not closed")) else text.append(ch)
                    i++
                }
                i++
                out += Token.Str(text.toString(), start, i)
            }
            c in 'a'..'z' || c in 'A'..'Z' || c == '_' -> {
                while (i < src.length && (src[i] in 'a'..'z' || src[i] in 'A'..'Z' || src[i] in '0'..'9' || src[i] == '_')) i++
                out += Token.Id(src.substring(start, i), start, i)
            }
            else -> {
                val two = src.substring(i, minOf(i + 2, src.length))
                val op = if (two in setOf(">=", "<=", "==", "!=")) two else c.toString()
                if (op.length == 1 && c !in "+-*/><(),") fail("\"$c\" is not expected here")
                i += op.length
                out += Token.Op(op, start, i)
            }
        }
    }
    return out
}

private val ARITY = mapOf("if" to 2..3, "round" to 1..1, "abs" to 1..1, "min" to 1..64, "max" to 1..64, "empty" to 1..1)
private val UUID = Regex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")

private class Parser(private val tokens: List<Token>) {
    private var at = 0
    private var nodes = 0

    fun parse(): Formula {
        if (tokens.isEmpty()) fail("The formula is empty")
        val out = comparison(0)
        if (at != tokens.size) fail("There is something extra at the end")
        return out
    }

    private fun node(node: Formula): Formula {
        if (++nodes > MAX_NODES) fail("The formula is too large")
        return node
    }

    private fun deep(depth: Int) { if (depth > MAX_DEPTH) fail("The formula is nested too deeply") }
    private fun op(): String? = (tokens.getOrNull(at) as? Token.Op)?.value
    private fun expect(value: String) { if (op() != value) fail("\"$value\" is missing") else at++ }

    private fun chain(ops: Set<String>, depth: Int, next: (Int) -> Formula): Formula {
        var left = next(depth)
        while (true) {
            val op = op()?.takeIf { it in ops } ?: return left
            at++
            left = node(Formula.Binary(op, left, next(depth)))
        }
    }

    private fun comparison(depth: Int): Formula {
        deep(depth)
        return chain(setOf(">", "<", ">=", "<=", "==", "!="), depth, ::sum)
    }
    private fun sum(depth: Int): Formula = chain(setOf("+", "-"), depth, ::term)
    private fun term(depth: Int): Formula = chain(setOf("*", "/"), depth, ::primary)

    private fun primary(depth: Int): Formula {
        deep(depth)
        return when (val token = tokens.getOrNull(at++) ?: fail("The formula is not finished")) {
            is Token.Num -> node(Formula.Literal(token.value))
            is Token.Str -> node(Formula.Literal(token.value))
            is Token.Id -> named(token.value, depth)
            is Token.Op -> when (token.value) {
                "(" -> comparison(depth + 1).also { expect(")") }
                "-" -> node(Formula.Negate(primary(depth + 1)))
                else -> fail("\"${token.value}\" is not expected here")
            }
        }
    }

    private fun named(name: String, depth: Int): Formula {
        if (op() != "(") return if (name == "empty") node(Formula.Literal(null)) else fail("\"$name\" is not known")
        if (name == "prop") return prop(depth)
        val arity = ARITY[name] ?: fail("There is no function \"$name\"")
        expect("(")
        val args = ArrayList<Formula>()
        if (op() != ")") {
            args += comparison(depth + 1)
            while (op() == ",") {
                at++
                args += comparison(depth + 1)
            }
        }
        expect(")")
        if (args.size !in arity) fail("$name() takes ${if (arity.first == arity.last) arity.first else "${arity.first} to ${arity.last}"} values")
        return node(Formula.Call(name, args))
    }

    private fun prop(depth: Int): Formula {
        expect("(")
        val id = (tokens.getOrNull(at++) as? Token.Str)?.value ?: fail("prop() needs a property name in quotes")
        expect(")")
        deep(depth + 1)
        if (!UUID.matches(id)) fail("There is no property \"$id\"")
        return node(Formula.Prop(id))
    }
}

private val parsed = object : LinkedHashMap<String, Formula>(64, 0.75f, true) {
    override fun removeEldestEntry(eldest: Map.Entry<String, Formula>) = size > 512
}

fun parseFormula(src: String): Formula =
    synchronized(parsed) { parsed[src] } ?: Parser(tokenize(src)).parse().also { synchronized(parsed) { parsed[src] = it } }

/** Counts the work of one cell, formulas it refers to included. */
class FormulaBudget { internal var steps = 0 }

private fun text(v: FormulaValue): String = when (v) {
    null -> ""
    is Double -> numberText(v)
    else -> v.toString()
}

private fun number(v: FormulaValue): Double = when (v) {
    is Double -> v
    true -> 1.0
    else -> 0.0
}

private fun compare(op: String, a: FormulaValue, b: FormulaValue): Boolean {
    val x = a ?: 0.0
    val y = b ?: 0.0
    if (op == "==") return x == y || x is Double && y is Double && x.compareTo(y) != 0 && x == y
    if (op == "!=") return x != y
    if (x is String && y is String) {
        val order = x.compareTo(y)
        return when (op) { ">" -> order > 0; "<" -> order < 0; ">=" -> order >= 0; else -> order <= 0 }
    }
    val m = number(x)
    val n = number(y)
    return when (op) { ">" -> m > n; "<" -> m < n; ">=" -> m >= n; else -> m <= n }
}

private fun arithmetic(op: String, a: FormulaValue, b: FormulaValue): FormulaValue {
    if (op == "+" && (a is String || b is String)) return text(a) + text(b)
    val x = a as? Double ?: 0.0
    val y = b as? Double ?: 0.0
    return when (op) { "+" -> x + y; "-" -> x - y; "*" -> x * y; else -> if (y == 0.0) null else x / y }
}

private fun truthy(v: FormulaValue): Boolean = when (v) {
    null, false, "" -> false
    is Double -> v != 0.0 && !v.isNaN()
    else -> true
}

fun evaluateFormula(formula: Formula, budget: FormulaBudget = FormulaBudget(), get: (String) -> FormulaValue): FormulaValue {
    fun eval(node: Formula): FormulaValue {
        if (++budget.steps > MAX_STEPS) fail("The formula takes too long")
        return when (node) {
            is Formula.Literal -> node.value
            is Formula.Prop -> get(node.id)
            is Formula.Negate -> (eval(node.of) as? Double)?.let { -it }
            is Formula.Binary -> {
                val a = eval(node.left)
                val b = eval(node.right)
                if (node.op in "+-*/") arithmetic(node.op, a, b) else compare(node.op, a, b)
            }
            is Formula.Call -> when (node.name) {
                "if" -> if (truthy(eval(node.args[0]))) eval(node.args[1]) else node.args.getOrNull(2)?.let(::eval)
                // Halves go up, as on the web: -2.5 rounds to -2.
                "round" -> (eval(node.args[0]) as? Double)?.let { floor(it + 0.5) }
                "abs" -> (eval(node.args[0]) as? Double)?.let(::abs)
                "min" -> node.args.map(::eval).filterIsInstance<Double>().minOrNull()
                "max" -> node.args.map(::eval).filterIsInstance<Double>().maxOrNull()
                else -> eval(node.args[0]).let { it == null || it == "" || it == 0.0 || it == -0.0 }
            }
        }
    }
    return eval(formula)
}

private fun mapNames(src: String, change: (String) -> String): String {
    val tokens = tokenize(src)
    val out = StringBuilder()
    var from = 0
    for (i in 0..tokens.size - 4) {
        val arg = tokens[i + 2] as? Token.Str ?: continue
        if ((tokens[i] as? Token.Id)?.value != "prop" || (tokens[i + 1] as? Token.Op)?.value != "(" || (tokens[i + 3] as? Token.Op)?.value != ")") continue
        out.append(src, from, arg.start).append('"').append(change(arg.value).replace("\\", "\\\\").replace("\"", "\\\"")).append('"')
        from = arg.end
    }
    return out.append(src, from, src.length).toString()
}

/** The formula with property names, for showing and editing. */
fun formulaToDisplay(src: String, nameOf: (String) -> String?): String =
    runCatching { mapNames(src) { nameOf(it) ?: it } }.getOrDefault(src)

/** The stored form of a typed formula. Throws [FormulaException] with a message for the person. */
fun formulaFromDisplay(src: String, idOf: (String) -> String?): String =
    mapNames(src) { idOf(it) ?: fail("There is no property \"$it\"") }.also(::parseFormula)
