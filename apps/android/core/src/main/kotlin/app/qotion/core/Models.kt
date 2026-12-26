package app.qotion.core

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

// What the server sends (docs: apps/server/openapi.v1.json). Members the app does not use are left out.

@Serializable data class Capabilities(val google: Boolean = false, val testAuth: Boolean = false, val appSignIn: Boolean = false)
@Serializable data class ServerMeta(val serverVersion: String, val capabilities: Capabilities)
@Serializable data class Account(val index: Int, val userId: String, val email: String, val name: String, val image: String? = null)
@Serializable data class Accounts(val accounts: List<Account>)
@Serializable data class Workspace(val id: String, val slug: String, val name: String, val icon: String? = null, val kind: String = "shared", val role: String = "member")
@Serializable data class Workspaces(val workspaces: List<Workspace>, val lastWorkspaceId: String? = null)
@Serializable data class Team(
    val id: String, val name: String, val icon: String? = null, val visibility: String = "open", val kind: String = "team",
    val isDefault: Boolean = false, val myRole: String? = null, val memberCount: Int = 0, val requested: Boolean = false,
)
@Serializable data class WorkspaceDetail(val workspace: Workspace, val teams: List<Team>)
@Serializable data class Teams(val teams: List<Team>)
@Serializable data class Member(val userId: String, val name: String, val email: String = "", val image: String? = null, val role: String = "member")
@Serializable data class Members(val members: List<Member>)

@Serializable data class Page(
    val id: String, val workspaceId: String, val teamId: String, val parentType: String, val parentPageId: String? = null, val collectionId: String? = null,
    val title: String = "", val icon: String? = null, val position: String = "", val version: Int = 0, val createdBy: String = "", val updatedAt: String = "",
    val trashedAt: String? = null, val fullWidth: Boolean = false, val smallText: Boolean = false, val cover: JsonElement? = null, val isTemplate: Boolean = false,
)
@Serializable data class TeamRef(val id: String, val name: String, val visibility: String = "open", val kind: String = "team")
@Serializable data class PageTree(val teams: List<TeamRef>, val pages: List<Page>)
@Serializable data class Breadcrumb(val id: String, val title: String)
@Serializable data class PageDetail(val page: Page, val breadcrumbs: List<Breadcrumb> = emptyList(), val canEdit: Boolean = false, val isDatabase: Boolean = false, val hasChildren: Boolean = false)
@Serializable data class PageAnswer(val page: Page)
@Serializable data class Favorite(val pageId: String, val title: String, val icon: String? = null, val teamId: String, val parentType: String, val collectionId: String? = null, val position: String = "")
@Serializable data class Favorites(val items: List<Favorite>)
@Serializable data class TrashItem(val id: String, val title: String, val teamId: String, val trashedAt: String, val trashedBy: String? = null, val parentTitle: String? = null, val isDatabase: Boolean = false)
@Serializable data class TrashList(val items: List<TrashItem>, val nextCursor: String? = null)
@Serializable data class SearchHit(val pageId: String, val title: String, val teamId: String, val parentTitle: String? = null, val snippet: String? = null, val updatedAt: String, val kind: String = "page")
@Serializable data class SearchResult(val hits: List<SearchHit>, val nextCursor: String? = null)
@Serializable data class PageTemplate(val id: String, val title: String, val description: String = "", val category: String = "", val icon: String = "")
@Serializable data class PageTemplates(val templates: List<PageTemplate>)

@Serializable data class Collection(
    val id: String, val teamId: String, val title: String = "", val description: String = "", val isInline: Boolean = false, val parentPageId: String? = null,
    val version: Int = 0, val descriptionHidden: Boolean = false,
)
@Serializable data class Property(val collectionId: String, @SerialName("def") val rawDef: JsonObject, val position: String, val version: Int) {
    val def: PropertyDef? by lazy { PropertyDef.of(rawDef) }
}
@Serializable data class View(val collectionId: String, val hostPageId: String? = null, @SerialName("config") val rawConfig: JsonObject, val position: String, val version: Int) {
    val config: ViewConfig get() = ViewConfig(rawConfig)
}
@Serializable data class CollectionBundle(val collection: Collection, val properties: List<Property>, val views: List<View>)
@Serializable data class CollectionRef(val id: String, val title: String, val teamId: String, val isInline: Boolean = false)
@Serializable data class CollectionList(val items: List<CollectionRef>)
@Serializable data class RelatedRef(val id: String, val collectionId: String, val title: String, val icon: String? = null)
@Serializable data class RelatedRefs(val refs: List<RelatedRef>)
@Serializable data class PreviewLine(val type: String, val text: String, val checked: Boolean = false)
@Serializable data class RowPreview(val kind: String, val lines: List<PreviewLine> = emptyList(), val fileId: String? = null)
@Serializable data class Row(
    override val id: String, val collectionId: String, val title: String = "", override val props: Map<String, JsonElement> = emptyMap(), val position: String = "", val version: Int = 0,
    override val createdAt: String, override val createdBy: String? = null, val updatedAt: String = "", val updatedBy: String? = null,
    @SerialName("lastEditedAt") override val editedAt: String? = null, @SerialName("lastEditedBy") override val editedBy: String? = null,
    val preview: RowPreview? = null, val cover: JsonElement? = null, val icon: String? = null, override val rollups: Map<String, JsonElement> = emptyMap(),
) : QueryRow
@Serializable data class RowsPage(val rows: List<Row>, val nextCursor: String? = null, val truncated: Boolean = false, val related: List<RelatedRef> = emptyList())
@Serializable data class RowAnswer(val row: Row, val related: List<RelatedRef> = emptyList())
@Serializable data class PropertyAnswer(val property: Property, val convertedRows: Int = 0)
@Serializable data class ViewAnswer(val view: View)
@Serializable data class RowTemplate(val id: String, val title: String, val icon: String? = null)
@Serializable data class RowTemplates(val templates: List<RowTemplate>, val defaultTemplateId: String? = null)

@Serializable data class FileMeta(val id: String, val pageId: String, val name: String, val mime: String, val size: Long, val status: String, val url: String)
@Serializable data class UploadInstruction(val url: String, val headers: Map<String, String> = emptyMap())
@Serializable data class NewFile(val file: FileMeta, val upload: UploadInstruction)
@Serializable data class FileAnswer(val file: FileMeta)

@Serializable data class CommentAuthor(val kind: String = "user", val id: String, val name: String? = null)
@Serializable data class CommentSpan(
    val type: String, val text: String? = null, val userId: String? = null, val href: String? = null,
    val bold: Boolean? = null, val italic: Boolean? = null, val code: Boolean? = null, val strike: Boolean? = null,
)
@Serializable data class CommentBody(val v: Int = 1, val spans: List<CommentSpan>)
@Serializable data class Comment(
    val id: String, val threadId: String, val author: CommentAuthor, val body: CommentBody? = null, val createdAt: String,
    val editedAt: String? = null, val deletedAt: String? = null, val version: Int = 0,
)
@Serializable data class CommentThread(
    val id: String, val pageId: String, val blockId: String? = null, val anchor: JsonObject? = null, val createdBy: String, val createdAt: String,
    val lastActivityAt: String = "", val resolvedAt: String? = null, val comments: List<Comment>,
) {
    val quote: String? get() = anchor?.get("quote").str
}
@Serializable data class CommentThreads(val threads: List<CommentThread>)
@Serializable data class ThreadAnswer(val thread: CommentThread)
@Serializable data class CommentAnswer(val comment: Comment)

@Serializable data class NoticeActor(val kind: String = "user", val id: String, val name: String, val clientName: String? = null)
@Serializable data class NoticePage(val id: String, val title: String)
@Serializable data class NoticeTeam(val id: String, val name: String, val role: String? = null)
@Serializable data class NoticeStatus(val propertyName: String, val to: String? = null)
@Serializable data class NoticeAssignment(val propertyName: String)
@Serializable data class NoticeInvite(val name: String, val email: String)
@Serializable data class Notice(
    val id: String, val type: String, val createdAt: String, val readAt: String? = null, val workspaceSlug: String = "", val actor: NoticeActor? = null, val page: NoticePage? = null,
    val team: NoticeTeam? = null, val blockId: String? = null, val threadId: String? = null, val commentId: String? = null, val excerpt: String? = null,
    val statusChange: NoticeStatus? = null, val assignment: NoticeAssignment? = null, val invite: NoticeInvite? = null,
)
@Serializable data class Notices(val items: List<Notice>, val nextCursor: String? = null, val unreadCount: Int = 0)
@Serializable data class UnreadAnswer(val unreadCount: Int)
@Serializable data class AppSignInAnswer(val accountIndex: Int)
@Serializable data class DuplicateAnswer(val page: Page)
@Serializable data class WatchAnswer(val state: String, val watching: Boolean)
@Serializable data class Activity(val items: List<ActivityItem>, val nextBefore: Int? = null)
@Serializable data class ActivityActor(val kind: String, val name: String? = null, val clientName: String? = null)
@Serializable data class ActivityItem(val seq: Int, val at: String, val verb: String, val actor: ActivityActor, val changed: List<String> = emptyList())

/** A page cover: a built-in gradient, an uploaded image or an https link. */
sealed interface Cover {
    data class Gallery(val id: String) : Cover
    data class Image(val fileId: String?, val url: String?, val focusY: Float) : Cover

    companion object {
        fun of(raw: JsonElement?): Cover? {
            val c = raw.obj ?: return null
            val focus = ((c["positionY"].num ?: 50.0) / 100).toFloat()
            return when (c["kind"].str) {
                "gallery" -> c["id"].str?.let(::Gallery)
                "file" -> c["fileId"].str?.let { Image(it, null, focus) }
                "link" -> c["url"].str?.takeIf { it.startsWith("https://", true) }?.let { Image(null, it, focus) }
                else -> null
            }
        }
    }
}
