package app.qotion.core

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.File
import java.time.Instant
import java.time.ZoneId

/** Checks the query engine against what Qotion's own code answers (native/fixtures/query.json). */
class QueryTest {
    private val fixture = AppJson.parseToJsonElement(File(System.getProperty("fixtures"), "query.json").readText()).obj!!
    private val schema = fixture["defs"].list!!.map { PropertyDef.of(it.obj!!)!! }.toSchema()
    private val zone = ZoneId.of(fixture["zone"].str)
    private fun names(key: String) = fixture[key].obj!!.mapValues { it.value.str!! }
    private val ctx = QueryContext(Instant.parse(fixture["now"].str), zone, 1, fixture["me"].str, names("people"), names("related"))
    private val rows = fixture["rows"].list!!.map { FixtureRow(it.obj!!) }

    private class FixtureRow(raw: JsonObject) : QueryRow {
        override val id = raw["id"].str!!
        override val createdAt = raw["createdAt"].str!!
        override val createdBy = raw["createdBy"].str
        override val editedAt = raw["lastEditedAt"].str
        override val editedBy = raw["lastEditedBy"].str
        override val props: Map<String, JsonElement> = raw["props"].obj!!
        override val rollups: Map<String, JsonElement> = raw["rollups"].obj!!
    }

    private fun order(list: List<QueryRow>) = list.map { rows.indexOf(it) + 1 }
    private fun numbers(raw: JsonElement?) = raw.list!!.map { it.num!!.toInt() }
    private fun same(what: String, want: JsonElement?, got: JsonElement?) =
        if (want.num != null) assertEquals(what, want.num, got.num) else assertEquals(what, want.orNull(), got.orNull())

    @Test fun `values and formulas`() = fixture["values"].list!!.forEachIndexed { i, want ->
        for ((id, value) in want.obj!!) same("row ${i + 1} ${schema[id]!!.name}", value, cellValue(rows[i], id, schema))
    }

    @Test fun `values as text`() = fixture["texts"].list!!.forEachIndexed { i, want ->
        for ((id, text) in want.obj!!) assertEquals("row ${i + 1} ${schema[id]!!.name}", text.str, formatValue(schema[id]!!, cellValue(rows[i], id, schema), zone, Names(ctx.people, ctx.related)))
    }

    @Test fun filters() = fixture["filters"].list!!.forEach { case ->
        val filter = Filter.of(case.obj!!["filter"]!!) as Filter.Group
        assertEquals("$filter", numbers(case.obj!!["rows"]), order(rows.filter { matchesFilter(it, filter, schema, ctx) }))
        assertEquals("$filter", case.obj!!["defaults"], JsonObject(defaultsFromFilter(filter, schema, ctx, under = fixture["under"].obj!!)))
        assertEquals(case.obj!!["filter"], filter.toJson())
    }

    @Test fun sorts() = fixture["sorts"].list!!.forEach { case ->
        val sorts = ViewConfig(jsonOf("sorts" to case.obj!!["sorts"])).sorts
        assertEquals("${sorts.map { schema[it.propertyId]?.name to it.descending }}", numbers(case.obj!!["rows"]), order(runQuery(rows, schema, ctx, sorts = sorts)))
    }

    @Test fun groups() = fixture["groups"].list!!.forEach { case ->
        val group = ViewConfig(jsonOf("group" to case.obj!!["group"])).group!!
        val got = groupRows(rows, group, schema, zone)
        val want = case.obj!!["groups"].list!!.map { it.obj!! }
        assertEquals("$group", want.map { it["key"].str to numbers(it["rows"]) }, got.map { it.key to order(it.rows) })
        want.zip(got).forEach { (w, g) -> same("$group ${g.key}", w["value"], g.value) }
    }

    @Test fun search() = fixture["searches"].list!!.forEach { case ->
        assertEquals(case.obj!!["q"].str, numbers(case.obj!!["rows"]), order(rows.filter { matchesSearch(it, case.obj!!["q"].str!!, schema) }))
    }

    @Test fun `formulas by name`() {
        assertEquals(fixture["displayed"].str, formulaToDisplay("round(prop(\"${schema.values.first { it.name == "Count" }.id}\")) + prop(\"01950000-0000-7000-8000-000000000999\")") { schema[it]?.name })
        val byName = schema.values.associate { it.name to it.id }
        assertEquals("prop(\"${byName["Count"]}\") + 1", formulaFromDisplay("prop(\"Count\") + 1", byName::get))
        assertThrows(FormulaException::class.java) { formulaFromDisplay("prop(\"Nope\")", byName::get) }
        assertThrows(FormulaException::class.java) { parseFormula("(".repeat(40) + "1" + ")".repeat(40)) }
    }

    @Test fun `editing a view keeps what this version does not know`() {
        val view = ViewConfig(AppJson.parseToJsonElement("""{"v":1,"id":"a","name":"V","type":"table","visible":[],"sorts":[{"propertyId":"p","direction":"ascending","nulls":"first"}],"glow":3}""").obj!!)
        val edited = view.withSorts(listOf(Sort("p", true), Sort("q", false))).withFilter(null)
        assertEquals("""[{"propertyId":"p","direction":"descending","nulls":"first"},{"propertyId":"q","direction":"ascending"}]""", edited.doc["sorts"].toString())
        assertEquals(3.0, edited.doc["glow"].num)
    }

    @Test fun `typed numbers`() {
        assertEquals(1234.5, parseNumberInput("1,234.5", "number"))
        assertEquals(50.0, parseNumberInput("50 %", "percent"))
        assertEquals(null, parseNumberInput("1,5", "number"))
        assertEquals("1e+21", numberText(1e21))
        assertEquals("0.1", numberText(0.1))
        assertEquals("1.5e-7", numberText(1.5e-7))
    }
}
