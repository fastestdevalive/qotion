import Foundation

/// The conditions of a filter rule: which ones a property takes, how they read and what they start with.
public enum Operators {
    private static let STRING = ["string_is", "string_is_not", "string_contains", "string_does_not_contain", "string_starts_with", "string_ends_with"]
    private static let NUMBER = ["number_equals", "number_does_not_equal", "number_greater_than", "number_greater_than_or_equal_to", "number_less_than", "number_less_than_or_equal_to"]
    private static let DATE = ["date_is", "date_is_before", "date_is_after", "date_is_on_or_before", "date_is_on_or_after", "date_is_within"]
    private static let EMPTY = ["is_empty", "is_not_empty"]
    private static let PERSON = ["person_is", "person_is_not"]
    private static let RELATION = ["relation_contains", "relation_does_not_contain"]
    private static let ENUM = ["enum_is", "enum_is_not"]
    private static let STATUS = ["status_is", "status_is_not", "status_is_group"]
    private static let CHECKBOX = ["checkbox_is", "checkbox_is_not"]
    public static let known = Set([STRING, NUMBER, DATE, EMPTY, PERSON, RELATION, ENUM, STATUS, CHECKBOX].flatMap { $0 })

    private static let LABELS = [
        "string_is": "is", "string_is_not": "is not", "string_contains": "contains", "string_does_not_contain": "does not contain",
        "string_starts_with": "starts with", "string_ends_with": "ends with", "number_equals": "=", "number_does_not_equal": "≠",
        "number_greater_than": ">", "number_greater_than_or_equal_to": "≥", "number_less_than": "<", "number_less_than_or_equal_to": "≤",
        "date_is": "is", "date_is_before": "is before", "date_is_after": "is after", "date_is_on_or_before": "is on or before",
        "date_is_on_or_after": "is on or after", "date_is_within": "is within", "enum_is": "is", "enum_is_not": "is not",
        "status_is": "is", "status_is_not": "is not", "status_is_group": "is in group", "checkbox_is": "is", "checkbox_is_not": "is not",
        "person_is": "is", "person_is_not": "is not", "relation_contains": "contains", "relation_does_not_contain": "does not contain",
        "is_empty": "is empty", "is_not_empty": "is not empty",
    ]

    public static func label(_ def: PropertyDef, _ op: String) -> String {
        if def.type == .person && PERSON.contains(op) { return op == "person_is" ? "contains" : "does not contain" }
        return LABELS[op] ?? words(op)
    }

    public static func forProperty(_ def: PropertyDef, _ schema: Schema) -> [String] {
        switch def.type {
        case .title, .text, .url, .email, .phone: return STRING + EMPTY
        case .number: return NUMBER + EMPTY
        case .select, .multiSelect: return ENUM + EMPTY
        case .status: return STATUS + EMPTY
        case .date: return DATE + EMPTY
        case .checkbox: return CHECKBOX
        case .files: return EMPTY
        case .createdTime, .lastEditedTime: return DATE
        case .createdBy, .lastEditedBy: return PERSON
        case .person: return PERSON + EMPTY
        case .relation: return RELATION + EMPTY
        case .rollup:
            switch rollupKind(def.rollupFunction) {
            case "date": return DATE + EMPTY
            case "list": return ["string_contains", "string_does_not_contain"] + EMPTY
            default: return NUMBER + EMPTY
            }
        case .formula:
            switch resultKind(def, schema, [def.id]) {
            case .text: return STRING + EMPTY
            case .checkbox: return CHECKBOX
            default: return NUMBER + EMPTY
            }
        case .unknown: return []
        }
    }

    /// What kind of value an operator takes; nil for none.
    public static func valueKind(_ op: String) -> String? {
        if EMPTY.contains(op) { return nil }
        if op == "date_is_within" { return "range" }
        if DATE.contains(op) { return "date" }
        if op == "status_is_group" { return "status_group" }
        if ENUM.contains(op) || STATUS.contains(op) { return "option" }
        if NUMBER.contains(op) { return "number" }
        if PERSON.contains(op) { return "person" }
        if RELATION.contains(op) { return "row" }
        return CHECKBOX.contains(op) ? "checkbox" : "text"
    }

    private static func startValue(_ op: String) -> JSON? {
        switch valueKind(op) {
        case "checkbox": return ["type": "exact", "value": true]
        case "text": return ["type": "exact", "value": ""]
        case "range": return ["type": "range", "value": "this_week"]
        default: return nil
        }
    }

    /// A new rule with the first condition the property takes. Text starts on "contains".
    public static func freshRule(_ def: PropertyDef, _ schema: Schema) -> FilterRule {
        let ops = forProperty(def, schema)
        let op = def.type != .formula && ops.contains("string_contains") ? "string_contains" : ops.first ?? "is_empty"
        return FilterRule(def.id, op, startValue(op))
    }

    /// The rule with another condition; its value stays when the new condition takes the same kind.
    public static func retarget(_ rule: FilterRule, _ op: String) -> FilterRule {
        FilterRule(rule.propertyId, op, rule.value != nil && valueKind(op) == valueKind(rule.op) ? rule.value : startValue(op))
    }

    private static func resultKind(_ def: PropertyDef, _ schema: Schema, _ seen: Set<String>) -> PropertyType {
        (try? parseFormula(def.expression)).map { resultKind($0, schema, seen) } ?? .number
    }

    private static func resultKind(_ node: Formula, _ schema: Schema, _ seen: Set<String>) -> PropertyType {
        switch node {
        case .literal(let v): return v.isText ? .text : .number
        case .negate: return .number
        case .binary(let op, let l, let r):
            if !"+-*/".contains(op) { return .checkbox }
            return op == "+" && (resultKind(l, schema, seen) == .text || resultKind(r, schema, seen) == .text) ? .text : .number
        case .call(let name, let args):
            if name == "empty" { return .checkbox }
            if name == "if" { return resultKind(args[1] == .literal(.none) && args.count > 2 ? args[2] : args[1], schema, seen) }
            return .number
        case .prop(let id):
            guard let def = schema[id], !seen.contains(id) else { return .number }
            if def.type == .formula { return resultKind(def, schema, seen.union([id])) }
            return def.type == .number || def.type == .checkbox ? def.type : .text
        }
    }
}

public func rollupKind(_ function: String) -> String {
    switch function {
    case "show_original", "show_unique": return "list"
    case "earliest_date", "latest_date": return "date"
    default: return "number"
    }
}

/// What a rollup can calculate, with its name.
public let ROLLUPS: [(key: String, label: String)] = [
    ("show_original", "Show original"), ("show_unique", "Show unique values"), ("count_all", "Count all"), ("count_values", "Count values"), ("count_unique", "Count unique values"),
    ("count_empty", "Count empty"), ("count_not_empty", "Count not empty"), ("percent_empty", "Percent empty"), ("percent_not_empty", "Percent not empty"), ("checked", "Checked"),
    ("unchecked", "Unchecked"), ("percent_checked", "Percent checked"), ("sum", "Sum"), ("average", "Average"), ("median", "Median"), ("min", "Min"), ("max", "Max"), ("range", "Range"),
    ("earliest_date", "Earliest date"), ("latest_date", "Latest date"), ("date_range", "Date range"),
]
public func rollupLabel(_ key: String) -> String { ROLLUPS.first { $0.key == key }?.label ?? words(key) }

/// The calculations that fit a property of the linked database.
public func rollupFunctions(for type: PropertyType) -> [String] {
    let always = ROLLUPS.prefix(9).map(\.key)
    switch type {
    case .relation, .rollup, .unknown: return []
    case .number, .formula: return always + ["sum", "average", "median", "min", "max", "range"]
    case .date, .createdTime, .lastEditedTime: return always + ["earliest_date", "latest_date", "date_range"]
    case .checkbox: return always + ["checked", "unchecked", "percent_checked"]
    default: return always
    }
}
