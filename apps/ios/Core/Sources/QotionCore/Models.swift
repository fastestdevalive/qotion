import Foundation

// What the server sends (docs: apps/server/openapi.v1.json). Members the app does not use are left out. Reading is by hand:
// it is much faster than Codable for a large database, and a missing member never makes a whole answer unreadable.

public protocol Readable { init?(_ j: JSON) }

extension JSON {
    func string(_ key: String, _ or: String = "") -> String { self[key].str ?? or }
    func int(_ key: String) -> Int { self[key].num.map { Int($0) } ?? 0 }
    func flag(_ key: String) -> Bool { self[key].bool ?? false }
    func items<T: Readable>(_ key: String) -> [T] { (self[key].list ?? []).compactMap(T.init) }
    func one<T: Readable>(_ key: String) -> T? { self[key].flatMap(T.init) }
}

public struct ServerMeta: Readable {
    public let google: Bool, testAuth: Bool, appSignIn: Bool
    public init?(_ j: JSON) {
        guard j["serverVersion"].str != nil, let c = j["capabilities"] else { return nil }
        google = c.flag("google"); testAuth = c.flag("testAuth"); appSignIn = c.flag("appSignIn")
    }
}

public struct Account: Readable, Hashable, Identifiable {
    public var index: Int
    public let userId: String, email: String, name: String
    public var id: String { userId }
    public init?(_ j: JSON) {
        guard let user = j["userId"].str else { return nil }
        index = j.int("index"); userId = user; email = j.string("email"); name = j.string("name")
    }
}

public struct Workspace: Readable, Hashable, Identifiable {
    public let id: String, slug: String, name: String, icon: String?, kind: String, role: String
    public init?(_ j: JSON) {
        guard let id = j["id"].str else { return nil }
        self.id = id; slug = j.string("slug"); name = j.string("name"); icon = j["icon"].str; kind = j.string("kind", "shared"); role = j.string("role", "member")
    }
}

public struct Team: Readable, Hashable, Identifiable {
    public let id: String, name: String, icon: String?, visibility: String, kind: String, isDefault: Bool, myRole: String?
    public init?(_ j: JSON) {
        guard let id = j["id"].str else { return nil }
        self.id = id; name = j.string("name"); icon = j["icon"].str; visibility = j.string("visibility", "open"); kind = j.string("kind", "team"); isDefault = j.flag("isDefault"); myRole = j["myRole"].str
    }
    /// A person's own space is called Private everywhere.
    public var shownName: String { kind == "personal" ? "Private" : name }
}

public struct Member: Readable, Hashable, Identifiable {
    public let userId: String, name: String, email: String, role: String
    public var id: String { userId }
    public init?(_ j: JSON) {
        guard let id = j["userId"].str else { return nil }
        userId = id; name = j.string("name"); email = j.string("email"); role = j.string("role", "member")
    }
}

public struct Page: Readable, Hashable, Identifiable {
    public let id: String, teamId: String, parentType: String, parentPageId: String?, collectionId: String?
    public var title: String, icon: String?, cover: JSON?, fullWidth: Bool, smallText: Bool
    public let position: String, version: Int, updatedAt: String, trashedAt: String?, isTemplate: Bool
    public init?(_ j: JSON) {
        guard let id = j["id"].str else { return nil }
        self.id = id; teamId = j.string("teamId"); parentType = j.string("parentType"); parentPageId = j["parentPageId"].str; collectionId = j["collectionId"].str
        title = j.string("title"); icon = j["icon"].str; cover = j["cover"]; fullWidth = j.flag("fullWidth"); smallText = j.flag("smallText")
        position = j.string("position"); version = j.int("version"); updatedAt = j.string("updatedAt"); trashedAt = j["trashedAt"].str; isTemplate = j.flag("isTemplate")
    }
    public var shownTitle: String { title.isEmpty ? "New page" : title }

    func with(_ values: [String: JSON]) -> Page {
        var p = self
        if let v = values["title"] { p.title = v.str ?? "" }
        if let v = values["icon"] { p.icon = v.str }
        if let v = values["cover"] { p.cover = v.orNil }
        if let v = values["fullWidth"]?.bool { p.fullWidth = v }
        if let v = values["smallText"]?.bool { p.smallText = v }
        return p
    }
}

public struct Breadcrumb: Readable, Hashable, Identifiable {
    public let id: String, title: String
    public init?(_ j: JSON) { guard let id = j["id"].str else { return nil }; self.id = id; title = j.string("title") }
}

public struct PageDetail: Readable {
    public var page: Page
    public let breadcrumbs: [Breadcrumb], canEdit: Bool, isDatabase: Bool
    public init?(_ j: JSON) {
        guard let page: Page = j.one("page") else { return nil }
        self.page = page; breadcrumbs = j.items("breadcrumbs"); canEdit = j.flag("canEdit"); isDatabase = j.flag("isDatabase")
    }
}

public struct Favorite: Readable, Hashable, Identifiable {
    public let pageId: String, title: String, icon: String?, position: String
    public var id: String { pageId }
    public init?(_ j: JSON) { guard let id = j["pageId"].str else { return nil }; pageId = id; title = j.string("title"); icon = j["icon"].str; position = j.string("position") }
}

public struct TrashItem: Readable, Hashable, Identifiable {
    public let id: String, title: String, trashedAt: String, parentTitle: String?, isDatabase: Bool
    public init?(_ j: JSON) { guard let id = j["id"].str else { return nil }; self.id = id; title = j.string("title"); trashedAt = j.string("trashedAt"); parentTitle = j["parentTitle"].str; isDatabase = j.flag("isDatabase") }
}

public struct SearchHit: Readable, Hashable, Identifiable {
    public let pageId: String, title: String, teamId: String, parentTitle: String?, snippet: String?
    public var id: String { pageId }
    public init?(_ j: JSON) { guard let id = j["pageId"].str else { return nil }; pageId = id; title = j.string("title"); teamId = j.string("teamId"); parentTitle = j["parentTitle"].str; snippet = j["snippet"].str }
}

public struct PageTemplate: Readable, Hashable, Identifiable {
    public let id: String, title: String, description: String, category: String, icon: String
    public init?(_ j: JSON) { guard let id = j["id"].str else { return nil }; self.id = id; title = j.string("title"); description = j.string("description"); category = j.string("category"); icon = j.string("icon") }
}

/// One answer of a list that goes on: the items and where the next part starts.
public struct Part<T: Readable> {
    public let items: [T]
    public let next: String?
    init(_ j: JSON, _ key: String = "items") { items = j.items(key); next = j["nextCursor"].str }
}

// MARK: Databases

public struct Collection: Readable, Hashable, Identifiable {
    public let id: String, teamId: String, title: String, description: String, isInline: Bool, parentPageId: String?, descriptionHidden: Bool
    public init?(_ j: JSON) {
        guard let id = j["id"].str else { return nil }
        self.id = id; teamId = j.string("teamId"); title = j.string("title"); description = j.string("description"); isInline = j.flag("isInline"); parentPageId = j["parentPageId"].str; descriptionHidden = j.flag("descriptionHidden")
    }
}

public struct Property: Readable {
    public let def: PropertyDef, position: String, version: Int
    public init?(_ j: JSON) { guard let d = j["def"].flatMap(PropertyDef.init) else { return nil }; def = d; position = j.string("position"); version = j.int("version") }
}

public struct DbView: Readable, Hashable, Identifiable {
    public var config: ViewConfig
    public let position: String, hostPageId: String?
    public var version: Int
    public var id: String { config.id }
    public init?(_ j: JSON) { guard let c = j["config"], c["id"].str != nil else { return nil }; config = ViewConfig(c); position = j.string("position"); hostPageId = j["hostPageId"].str; version = j.int("version") }
}

public struct CollectionBundle: Readable {
    public let collection: Collection, properties: [Property], views: [DbView]
    public init?(_ j: JSON) { guard let c: Collection = j.one("collection") else { return nil }; collection = c; properties = j.items("properties"); views = j.items("views") }
}

public struct CollectionRef: Readable, Hashable, Identifiable {
    public let id: String, title: String, teamId: String, isInline: Bool
    public init?(_ j: JSON) { guard let id = j["id"].str else { return nil }; self.id = id; title = j.string("title"); teamId = j.string("teamId"); isInline = j.flag("isInline") }
}

public struct RelatedRef: Readable, Hashable, Identifiable {
    public let id: String, collectionId: String, title: String, icon: String?
    public init?(_ j: JSON) { guard let id = j["id"].str else { return nil }; self.id = id; collectionId = j.string("collectionId"); title = j.string("title"); icon = j["icon"].str }
}

public struct PreviewLine: Readable, Hashable {
    public let type: String, text: String, checked: Bool
    public init?(_ j: JSON) { type = j.string("type"); text = j.string("text"); checked = j.flag("checked") }
}

public struct Row: Readable, QueryRow, Hashable, Identifiable {
    public let id: String, collectionId: String, position: String, version: Int
    public let createdAt: String, createdBy: String?, editedAt: String?, editedBy: String?
    public var props: [String: JSON]
    public let rollups: [String: JSON]
    public let icon: String?, cover: JSON?, previewLines: [PreviewLine], previewFileId: String?
    public init?(_ j: JSON) {
        guard let id = j["id"].str else { return nil }
        self.id = id; collectionId = j.string("collectionId"); position = j.string("position"); version = j.int("version")
        createdAt = j.string("createdAt"); createdBy = j["createdBy"].str; editedAt = j["lastEditedAt"].str; editedBy = j["lastEditedBy"].str
        props = j["props"].obj ?? [:]; rollups = j["rollups"].obj ?? [:]
        icon = j["icon"].str; cover = j["cover"]; previewLines = j["preview"]?.items("lines") ?? []; previewFileId = j["preview"]?["fileId"].str
    }
    public static func == (a: Row, b: Row) -> Bool { a.id == b.id && a.version == b.version && a.props == b.props && a.rollups == b.rollups && a.position == b.position && a.icon == b.icon && a.cover == b.cover && a.previewLines == b.previewLines }
    public func hash(into hasher: inout Hasher) { hasher.combine(id); hasher.combine(version) }
}

public struct RowTemplate: Readable, Hashable, Identifiable {
    public let id: String, title: String, icon: String?
    public init?(_ j: JSON) { guard let id = j["id"].str else { return nil }; self.id = id; title = j.string("title"); icon = j["icon"].str }
}

public struct FileMeta: Readable {
    public let id: String, name: String, mime: String, status: String
    public init?(_ j: JSON) { guard let id = j["id"].str else { return nil }; self.id = id; name = j.string("name"); mime = j.string("mime"); status = j.string("status") }
}

// MARK: Comments and inbox

public struct CommentSpan: Readable, Hashable {
    public var type: String, text: String?, userId: String?, href: String?, bold = false, italic = false, code = false, strike = false
    public init(text: String) { type = "text"; self.text = text }
    public init(userId: String) { type = "mention"; self.userId = userId }
    public init?(_ j: JSON) {
        type = j.string("type"); text = j["text"].str; userId = j["userId"].str; href = j["href"].str
        bold = j.flag("bold"); italic = j.flag("italic"); code = j.flag("code"); strike = j.flag("strike")
    }
    public var json: JSON {
        func on(_ b: Bool) -> JSON? { b ? true : nil }
        return .of(["type": .string(type), "text": text.map(JSON.string), "userId": userId.map(JSON.string), "href": href.map(JSON.string), "bold": on(bold), "italic": on(italic), "code": on(code), "strike": on(strike)])
    }
}

public struct Comment: Readable, Hashable, Identifiable {
    public let id: String, authorId: String, authorName: String?, body: [CommentSpan]?, createdAt: String, editedAt: String?, deletedAt: String?
    public init?(_ j: JSON) {
        guard let id = j["id"].str else { return nil }
        self.id = id; authorId = j["author"]?["id"].str ?? ""; authorName = j["author"]?["name"].str; body = j["body"]?.items("spans")
        createdAt = j.string("createdAt"); editedAt = j["editedAt"].str; deletedAt = j["deletedAt"].str
    }
}

public struct CommentThread: Readable, Hashable, Identifiable {
    public let id: String, blockId: String?, quote: String?, resolvedAt: String?, comments: [Comment]
    public init?(_ j: JSON) { guard let id = j["id"].str else { return nil }; self.id = id; blockId = j["blockId"].str; quote = j["anchor"]?["quote"].str; resolvedAt = j["resolvedAt"].str; comments = j.items("comments") }
}

public struct Notice: Readable, Hashable, Identifiable {
    public let id: String, type: String, createdAt: String
    public var readAt: String?
    public let actorName: String?, actorId: String?, pageId: String?, pageTitle: String?, teamName: String?, teamRole: String?, blockId: String?, threadId: String?, excerpt: String?
    public let statusProperty: String?, statusTo: String?, assignedProperty: String?, inviteName: String?
    public init?(_ j: JSON) {
        guard let id = j["id"].str else { return nil }
        self.id = id; type = j.string("type"); createdAt = j.string("createdAt"); readAt = j["readAt"].str
        actorName = j["actor"]?["name"].str; actorId = j["actor"]?["id"].str; pageId = j["page"]?["id"].str; pageTitle = j["page"]?["title"].str
        teamName = j["team"]?["name"].str; teamRole = j["team"]?["role"].str; blockId = j["blockId"].str; threadId = j["threadId"].str; excerpt = j["excerpt"].str
        statusProperty = j["statusChange"]?["propertyName"].str; statusTo = j["statusChange"]?["to"].str; assignedProperty = j["assignment"]?["propertyName"].str
        inviteName = j["invite"].flatMap { $0["name"].str ?? $0["email"].str }
    }
}

public struct ActivityItem: Readable, Hashable, Identifiable {
    public let id: Int, at: String, verb: String, actorName: String?, changed: [String]
    public init?(_ j: JSON) { id = j.int("seq"); at = j.string("at"); verb = j.string("verb"); actorName = j["actor"]?["name"].str; changed = j["changed"].strings }
}

/// A page cover: a built-in gradient, an uploaded image or an https link.
public enum Cover: Hashable {
    case gallery(String)
    case image(fileId: String?, url: String?, focusY: Double)

    public init?(_ raw: JSON?) {
        guard let c = raw else { return nil }
        let focus = (c["positionY"].num ?? 50) / 100
        switch c["kind"].str {
        case "gallery": guard let id = c["id"].str else { return nil }; self = .gallery(id)
        case "file": guard let id = c["fileId"].str else { return nil }; self = .image(fileId: id, url: nil, focusY: focus)
        case "link": guard let url = c["url"].str, url.lowercased().hasPrefix("https://") else { return nil }; self = .image(fileId: nil, url: url, focusY: focus)
        default: return nil
        }
    }
}
