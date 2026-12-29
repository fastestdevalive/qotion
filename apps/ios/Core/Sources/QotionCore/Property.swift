import Foundation

public enum PropertyType: String, CaseIterable, Sendable {
    case title, text, number, select
    case multiSelect = "multi_select"
    case status, date, person, files, checkbox, url, email, phone, formula, relation, rollup
    case createdTime = "created_time", createdBy = "created_by", lastEditedTime = "last_edited_time", lastEditedBy = "last_edited_by"
    /// A type from a newer Qotion: shown by name, never changed.
    case unknown

    public static func of(_ key: String?) -> PropertyType { key.flatMap(PropertyType.init(rawValue:)) ?? .unknown }

    public var label: String {
        switch self {
        case .multiSelect: return "Multi-select"
        case .files: return "Files & media"
        case .url: return "URL"
        default: return words(rawValue)
        }
    }
    public var computed: Bool { [.formula, .createdTime, .lastEditedTime, .createdBy, .lastEditedBy, .rollup].contains(self) }
    public var hasOptions: Bool { self == .select || self == .multiSelect || self == .status }
    public var isPlainText: Bool { self == .url || self == .email || self == .phone }
    public var isTime: Bool { self == .createdTime || self == .lastEditedTime }
}

public struct SelectOption: Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var color: String
    public init(id: String, name: String, color: String) { self.id = id; self.name = name; self.color = color }
    public var json: JSON { ["id": .string(id), "name": .string(name), "color": .string(color)] }
}

public struct StatusGroup: Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var optionIds: [String]
    public var json: JSON { ["id": .string(id), "name": .string(name), "optionIds": .strings(optionIds)] }
}

public struct OptionGroup: Hashable, Sendable {
    public var id: String?
    public var name: String?
    public var options: [SelectOption]
}

extension JSON: ExpressibleByDictionaryLiteral {
    public init(dictionaryLiteral elements: (String, JSON)...) { self = .object(Dictionary(elements, uniquingKeysWith: { $1 })) }
}

/// One column of a database. `config` is kept as the server sent it, so saving never loses a newer setting.
public final class PropertyDef: Hashable, Identifiable {
    public let id: String
    public let name: String
    public let type: PropertyType
    public let config: JSON
    private let stored: [SelectOption]
    public let statusGroups: [StatusGroup]
    public let options: [SelectOption]
    private let optionById: [String: SelectOption]

    public init(id: String, name: String, type: PropertyType, config: JSON = [:]) {
        self.id = id; self.name = name; self.type = type; self.config = config
        let stored = (config["options"].list ?? []).compactMap { o in
            o["id"].str.map { SelectOption(id: $0, name: o["name"].str ?? "", color: o["color"].str ?? "default") }
        }
        let groups = type != .status ? [] : (config["groups"].list ?? []).compactMap { g in
            g["id"].str.map { StatusGroup(id: $0, name: g["name"].str ?? "", optionIds: g["optionIds"].strings) }
        }
        self.stored = stored
        statusGroups = groups
        options = PropertyDef.grouped(type, stored, groups, keepEmpty: false).flatMap(\.options)
        optionById = Dictionary(options.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    }

    /// Nil when it is not a property at all.
    public convenience init?(_ raw: JSON) {
        guard let id = raw["id"].str else { return nil }
        self.init(id: id, name: raw["name"].str ?? "", type: .of(raw["type"].str), config: raw["config"] ?? [:])
    }

    private static func grouped(_ type: PropertyType, _ stored: [SelectOption], _ groups: [StatusGroup], keepEmpty: Bool) -> [OptionGroup] {
        if !type.hasOptions { return [] }
        if type != .status { return [OptionGroup(id: nil, name: nil, options: stored)] }
        var left = Dictionary(stored.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let out = groups.map { g in OptionGroup(id: g.id, name: g.name, options: g.optionIds.compactMap { left.removeValue(forKey: $0) }) }.filter { keepEmpty || !$0.options.isEmpty }
        let rest = stored.filter { left[$0.id] != nil }
        return rest.isEmpty ? out : out + [OptionGroup(id: nil, name: nil, options: rest)]
    }

    /// The options under their headings, in display order. Only a status has headings.
    public func optionGroups(keepEmpty: Bool = false) -> [OptionGroup] { PropertyDef.grouped(type, stored, statusGroups, keepEmpty: keepEmpty) }

    public func option(_ id: String?) -> SelectOption? { id.flatMap { optionById[$0] } }
    public func picked(_ value: JSON?) -> [SelectOption] { value.strings.compactMap(option) }
    public func statusGroup(of optionId: String?) -> StatusGroup? { optionId.flatMap { id in statusGroups.first { $0.optionIds.contains(id) } } }

    public var numberFormat: String { config["format"].str ?? "number" }
    public var expression: String { config["expression"].str ?? "" }
    public var targetCollectionId: String? { config["targetCollectionId"].str }
    public var oneRelation: Bool { config["limit"].str == "one" }
    public var rollupFunction: String { config["function"].str ?? "" }

    public static func == (a: PropertyDef, b: PropertyDef) -> Bool { a === b || (a.id == b.id && a.name == b.name && a.type == b.type && a.config == b.config) }
    public func hash(into hasher: inout Hasher) { hasher.combine(id); hasher.combine(name) }
}

/// The columns by id, in their order.
public struct Schema {
    public let defs: [PropertyDef]
    private let byId: [String: PropertyDef]
    public init(_ defs: [PropertyDef]) { self.defs = defs; byId = Dictionary(defs.map { ($0.id, $0) }, uniquingKeysWith: { $1 }) }
    public subscript(id: String) -> PropertyDef? { byId[id] }
}

/// What each status property with a default gives a new row.
public func statusDefaults(_ defs: [PropertyDef]) -> [String: JSON] {
    var out: [String: JSON] = [:]
    for d in defs where d.type == .status { if let id = d.config["defaultOptionId"].str { out[d.id] = .string(id) } }
    return out
}

/// One entry of a "Files & media" value.
public struct FileItem: Hashable {
    public var fileId: String?
    public var url: String?
    public var name: String
    public var mime: String?
    public init(fileId: String?, url: String?, name: String, mime: String?) { self.fileId = fileId; self.url = url; self.name = name; self.mime = mime }

    public var isImage: Bool {
        if let mime { return mime.hasPrefix("image/") }
        return ["png", "jpg", "jpeg", "gif", "webp", "heic", "avif"].contains((name as NSString).pathExtension.lowercased())
    }
    public var json: JSON {
        if let fileId { return .of(["kind": "file", "fileId": .string(fileId), "name": .string(name), "mime": mime.map(JSON.string)]) }
        return ["kind": "link", "url": .string(url ?? ""), "name": .string(name)]
    }
}

public func filesOf(_ value: JSON?) -> [FileItem] {
    (value.list ?? []).compactMap { f in
        guard let name = f["name"].str, !name.isEmpty else { return nil }
        switch f["kind"].str {
        case "file": return f["fileId"].str.map { FileItem(fileId: $0, url: nil, name: name, mime: f["mime"].str) }
        case "link":
            guard let url = f["url"].str, isWebLink(url) else { return nil }
            return FileItem(fileId: nil, url: url, name: name, mime: nil)
        default: return nil
        }
    }
}

public func isWebLink(_ url: String) -> Bool { let u = url.lowercased(); return u.hasPrefix("http://") || u.hasPrefix("https://") }

/// The text of a title or text value.
public func plainText(_ value: JSON?) -> String { value.str ?? (value.list ?? []).map { $0["text"].str ?? "" }.joined() }
public func richText(_ text: String) -> JSON { text.isEmpty ? .array([]) : .array([["text": .string(text)]]) }
