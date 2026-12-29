import XCTest
@testable import QotionCore

private struct FixtureRow: QueryRow {
    let raw: JSON
    var id: String { raw["id"].str! }
    var createdAt: String { raw["createdAt"].str! }
    var createdBy: String? { raw["createdBy"].str }
    var editedAt: String? { raw["lastEditedAt"].str }
    var editedBy: String? { raw["lastEditedBy"].str }
    var props: [String: JSON] { raw["props"].obj! }
    var rollups: [String: JSON] { raw["rollups"].obj! }
}

/// Checks the query engine against what Qotion's own code answers (native/fixtures/query.json).
final class QueryTests: XCTestCase {
    private static let fixture: JSON = {
        let file = URL(fileURLWithPath: #filePath).appendingPathComponent("../../../../../../native/fixtures/query.json").standardized
        return try! JSON(parsing: Data(contentsOf: file))
    }()
    private var fixture: JSON { Self.fixture }
    private lazy var schema = Schema(fixture["defs"].list!.map { PropertyDef($0)! })
    private lazy var zone = TimeZone(identifier: fixture["zone"].str!)!
    private lazy var ctx = QueryContext(now: instant(fixture["now"].str!)!, zone: zone, weekStart: 1, me: fixture["me"].str,
                                        people: fixture["people"].obj!.mapValues { $0.str! }, related: fixture["related"].obj!.mapValues { $0.str! })
    private lazy var rows = fixture["rows"].list!.map(FixtureRow.init)

    private func order(_ list: [FixtureRow]) -> [Int] { list.map { r in rows.firstIndex { $0.id == r.id }! + 1 } }
    private func numbers(_ raw: JSON?) -> [Int] { raw.list!.map { Int($0.num!) } }

    func testValuesAndFormulas() {
        for (i, want) in fixture["values"].list!.enumerated() {
            for (id, value) in want.obj! { XCTAssertEqual(value.orNil, cellValue(rows[i], id, schema), "row \(i + 1) \(schema[id]!.name)") }
        }
    }

    func testValuesAsText() {
        for (i, want) in fixture["texts"].list!.enumerated() {
            for (id, text) in want.obj! {
                XCTAssertEqual(text.str, formatValue(schema[id]!, cellValue(rows[i], id, schema), zone, Names(people: ctx.people, related: ctx.related)), "row \(i + 1) \(schema[id]!.name)")
            }
        }
    }

    func testFilters() {
        for c in fixture["filters"].list! {
            guard case .group(let filter) = Filter(c["filter"]!) else { return XCTFail("\(c)") }
            XCTAssertEqual(numbers(c["rows"]), order(rows.filter { matchesFilter($0, filter, schema, ctx) }), "\(c["filter"]!)")
            XCTAssertEqual(c["defaults"], .object(defaultsFromFilter(filter, schema, ctx, under: fixture["under"].obj!)), "\(c["filter"]!)")
            XCTAssertEqual(c["filter"], Filter.group(filter).json)
        }
    }

    func testSorts() {
        for c in fixture["sorts"].list! {
            let sorts = ViewConfig(["sorts": c["sorts"]!]).sorts
            XCTAssertEqual(numbers(c["rows"]), order(runQuery(rows, schema, ctx, sorts: sorts)), "\(sorts.map { (schema[$0.propertyId]?.name ?? "?", $0.descending) })")
        }
    }

    func testGroups() {
        for c in fixture["groups"].list! {
            let got = groupRows(rows, ViewConfig(["group": c["group"]!]).group!, schema, zone)
            let want = c["groups"].list!
            XCTAssertEqual(want.map { $0["key"].str! }, got.map(\.key), "\(c["group"]!)")
            XCTAssertEqual(want.map { numbers($0["rows"]) }, got.map { order($0.rows) }, "\(c["group"]!)")
            for (w, g) in zip(want, got) { XCTAssertEqual(w["value"], g.value, g.key) }
        }
    }

    func testSearch() {
        for c in fixture["searches"].list! { XCTAssertEqual(numbers(c["rows"]), order(rows.filter { matchesSearch($0, c["q"].str!, schema) }), c["q"].str!) }
    }

    func testFormulasByName() throws {
        let count = schema.defs.first { $0.name == "Count" }!.id
        XCTAssertEqual(fixture["displayed"].str, formulaToDisplay("round(prop(\"\(count)\")) + prop(\"01950000-0000-7000-8000-000000000999\")") { schema[$0]?.name })
        let byName = { (name: String) in self.schema.defs.first { $0.name == name }?.id }
        XCTAssertEqual("prop(\"\(count)\") + 1", try formulaFromDisplay("prop(\"Count\") + 1", byName))
        XCTAssertThrowsError(try formulaFromDisplay("prop(\"Nope\")", byName))
        XCTAssertThrowsError(try parseFormula(String(repeating: "(", count: 40) + "1" + String(repeating: ")", count: 40)))
    }

    func testEditingAViewKeepsWhatThisVersionDoesNotKnow() throws {
        let view = ViewConfig(try JSON(parsing: #"{"v":1,"id":"a","name":"V","type":"table","visible":[],"sorts":[{"propertyId":"p","direction":"ascending","nulls":"first"}],"glow":3}"#))
        let edited = view.with(sorts: [Sort("p", true), Sort("q", false)]).with(filter: nil)
        XCTAssertEqual(try JSON(parsing: #"[{"propertyId":"p","direction":"descending","nulls":"first"},{"propertyId":"q","direction":"ascending"}]"#), edited.doc["sorts"])
        XCTAssertEqual(3, edited.doc["glow"].num)
    }

    func testNumbersAndText() throws {
        XCTAssertEqual(1234.5, parseNumberInput("1,234.5", "number"))
        XCTAssertEqual(50, parseNumberInput("50 %", "percent"))
        XCTAssertNil(parseNumberInput("1,5", "number"))
        XCTAssertEqual(["1e+21", "0.1", "1.5e-7", "-12.25", "123456789012345680000"], [1e21, 0.1, 1.5e-7, -12.25, 1.2345678901234568e20].map(numberText))
        let tricky = "a\"\\\n\u{1}é😀"
        XCTAssertEqual(tricky, try JSON(parsing: JSON.string(tricky).description).str)
        XCTAssertEqual("😀/", try JSON(parsing: #""\ud83d\ude00\/""#).str)
        XCTAssertThrowsError(try JSON(parsing: "[1,]"))
    }

    func testDays() {
        XCTAssertEqual("2026-12-26", Day(number: Day("2026-12-26")!.number).description)
        XCTAssertEqual("2024-02-29", Day("2024-01-31")!.adding(months: 1).description)
        XCTAssertEqual("2023-11-30", Day("2024-01-30")!.adding(months: -2).description)
        XCTAssertNil(Day("2026-02-30"))
        XCTAssertEqual(6, Day("2026-12-26")!.weekday)
        XCTAssertEqual("2026-07-01T15:30:00.000Z", zonedInstant(Day("2026-07-01")!, 9, 30, TimeZone(identifier: "America/Denver")!))
        XCTAssertEqual("9:05 AM", timeText(instant("2026-12-26T16:05:00Z")!, TimeZone(identifier: "America/Denver")!))
    }
}
