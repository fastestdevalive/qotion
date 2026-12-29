import Foundation

/// The totals under a table column.
public enum Calculate {
    private static let LABELS = [
        "count_all": "Count all", "count_values": "Count values", "count_unique": "Count unique", "count_empty": "Count empty",
        "count_not_empty": "Count not empty", "percent_empty": "Percent empty", "percent_not_empty": "Percent not empty", "sum": "Sum",
        "average": "Average", "median": "Median", "min": "Min", "max": "Max", "range": "Range", "earliest": "Earliest date",
        "latest": "Latest date", "checked": "Checked", "unchecked": "Unchecked", "percent_checked": "Percent checked",
    ]
    public static func label(_ kind: String) -> String { LABELS[kind] ?? words(kind) }
    private static let COMMON = ["count_all", "count_values", "count_unique", "count_empty", "count_not_empty", "percent_empty", "percent_not_empty"]
    private static let MATH = ["sum", "average", "median", "min", "max", "range"]
    private static let DATES = ["earliest", "latest"]

    public static func choices(for def: PropertyDef) -> [String] {
        switch def.type {
        case .checkbox: return ["count_all", "checked", "unchecked", "percent_checked"]
        case .number: return COMMON + MATH
        case .date, .createdTime, .lastEditedTime: return COMMON + DATES
        case .rollup: let kind = rollupKind(def.rollupFunction); return kind == "number" ? COMMON + MATH : kind == "date" ? COMMON + DATES : COMMON
        default: return COMMON
        }
    }

    public static func run(_ kind: String, _ def: PropertyDef, _ values: [JSON?], _ zone: TimeZone) -> String {
        let filled = values.filter { !isEmptyValue(def, $0) }
        let total = values.count
        let checked = values.filter { $0.bool == true }.count
        let plain = def.type == .rollup ? filled.map(rollupPlain) : filled
        func percent(_ part: Int) -> String { "\(total == 0 ? 0 : Int((Double(part) * 100 / Double(total) + 0.5).rounded(.down)))%" }
        var picks: [JSON] { def.type == .multiSelect || def.type == .person ? filled.flatMap { $0.list ?? [] } : filled.compactMap { $0 } }
        switch kind {
        case "count_all": return "\(total)"
        case "count_values": return "\(picks.count)"
        case "count_unique": return "\(Set(picks).count)"
        case "count_empty": return "\(total - filled.count)"
        case "count_not_empty": return "\(filled.count)"
        case "percent_empty": return percent(total - filled.count)
        case "percent_not_empty": return percent(filled.count)
        case "checked": return "\(checked)"
        case "unchecked": return "\(total - checked)"
        case "percent_checked": return percent(checked)
        case "earliest": return formatDate(plain.compactMap { DateValue($0) }.min { $0.start < $1.start }, zone)
        case "latest": return formatDate(plain.compactMap { DateValue($0) }.max { $0.start < $1.start }, zone)
        default: return math(kind, plain.compactMap(\.num).sorted())
        }
    }

    private static func math(_ kind: String, _ n: [Double]) -> String {
        guard let first = n.first, let last = n.last else { return "" }
        let sum = n.reduce(0, +), middle = n.count / 2
        let result: Double
        switch kind {
        case "sum": result = sum
        case "average": result = sum / Double(n.count)
        case "median": result = n.count % 2 == 1 ? n[middle] : (n[middle - 1] + n[middle]) / 2
        case "min": result = first
        case "max": result = last
        case "range": result = last - first
        default: return ""
        }
        return numberText((result * 100 + 0.5).rounded(.down) / 100)
    }
}
