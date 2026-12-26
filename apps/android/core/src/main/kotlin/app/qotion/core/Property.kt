package app.qotion.core

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

enum class PropertyType(val key: String, val label: String) {
    Title("title", "Title"), Text("text", "Text"), Number("number", "Number"), Select("select", "Select"),
    MultiSelect("multi_select", "Multi-select"), Status("status", "Status"), Date("date", "Date"), Person("person", "Person"),
    Files("files", "Files & media"), Checkbox("checkbox", "Checkbox"), Url("url", "URL"), Email("email", "Email"), Phone("phone", "Phone"),
    Formula("formula", "Formula"), Relation("relation", "Relation"), Rollup("rollup", "Rollup"), CreatedTime("created_time", "Created time"),
    CreatedBy("created_by", "Created by"), LastEditedTime("last_edited_time", "Last edited time"), LastEditedBy("last_edited_by", "Last edited by"),
    /** A type from a newer Qotion: shown by name, never changed. */
    Unknown("unknown", "Unknown");

    val computed: Boolean get() = this in COMPUTED
    val hasOptions: Boolean get() = this == Select || this == MultiSelect || this == Status
    val isPlainText: Boolean get() = this == Url || this == Email || this == Phone
    val isTime: Boolean get() = this == CreatedTime || this == LastEditedTime

    companion object {
        private val COMPUTED = setOf(Formula, CreatedTime, LastEditedTime, CreatedBy, LastEditedBy, Rollup)
        fun of(key: String?): PropertyType = entries.find { it.key == key && it != Unknown } ?: Unknown
    }
}

data class SelectOption(val id: String, val name: String, val color: String) {
    fun toJson() = jsonOf("id" to js(id), "name" to js(name), "color" to js(color))
}

data class StatusGroup(val id: String, val name: String, val optionIds: List<String>) {
    fun toJson() = jsonOf("id" to js(id), "name" to js(name), "optionIds" to js(optionIds))
}

data class OptionGroup(val id: String?, val name: String?, val options: List<SelectOption>)

/** One column of a database. [config] is kept as the server sent it, so saving never loses a newer setting. */
data class PropertyDef(val id: String, val name: String, val type: PropertyType, val config: JsonObject = JsonObject(emptyMap())) {
    private val storedOptions: List<SelectOption> by lazy {
        config["options"].list.orEmpty().mapNotNull { raw ->
            val o = raw.obj
            val id = o?.get("id").str ?: return@mapNotNull null
            SelectOption(id, o?.get("name").str.orEmpty(), o?.get("color").str ?: "default")
        }
    }

    val statusGroups: List<StatusGroup> by lazy {
        if (type != PropertyType.Status) return@lazy emptyList()
        config["groups"].list.orEmpty().mapNotNull { raw ->
            val g = raw.obj
            StatusGroup(g?.get("id").str ?: return@mapNotNull null, g?.get("name").str.orEmpty(), g?.get("optionIds").strings)
        }
    }

    /** The options under their headings, in display order. Only a status has headings. */
    fun optionGroups(keepEmpty: Boolean = false): List<OptionGroup> {
        if (!type.hasOptions) return emptyList()
        if (type != PropertyType.Status) return listOf(OptionGroup(null, null, storedOptions))
        val left = storedOptions.associateByTo(LinkedHashMap()) { it.id }
        val out = statusGroups.map { g -> OptionGroup(g.id, g.name, g.optionIds.mapNotNull(left::remove)) }.filter { keepEmpty || it.options.isNotEmpty() }
        return if (left.isEmpty()) out else out + OptionGroup(null, null, left.values.toList())
    }

    val options: List<SelectOption> by lazy { optionGroups().flatMap { it.options } }
    private val optionById: Map<String, SelectOption> by lazy { options.associateBy { it.id } }

    fun option(id: String?): SelectOption? = id?.let(optionById::get)
    fun picked(value: JsonElement?): List<SelectOption> = value.list.orEmpty().mapNotNull { option(it.str) }
    fun statusGroupOf(optionId: String?): StatusGroup? = statusGroups.find { optionId in it.optionIds }

    val numberFormat: String get() = config["format"].str ?: "number"
    val expression: String get() = config["expression"].str.orEmpty()
    val targetCollectionId: String? get() = config["targetCollectionId"].str
    val oneRelation: Boolean get() = config["limit"].str == "one"
    val rollupFunction: String get() = config["function"].str.orEmpty()

    companion object {
        /** Null when it is not a property at all. */
        fun of(raw: JsonObject): PropertyDef? {
            val id = raw["id"].str ?: return null
            return PropertyDef(id, raw["name"].str.orEmpty(), PropertyType.of(raw["type"].str), raw["config"].obj ?: JsonObject(emptyMap()))
        }
    }
}

typealias Schema = Map<String, PropertyDef>

fun List<PropertyDef>.toSchema(): Schema = associateByTo(LinkedHashMap()) { it.id }

/** What each status property with a default gives a new row. */
fun statusDefaults(defs: Iterable<PropertyDef>): Map<String, JsonElement> =
    defs.filter { it.type == PropertyType.Status }.mapNotNull { d -> d.config["defaultOptionId"].str?.let { d.id to js(it) } }.toMap()

/** One entry of a "Files & media" value. */
data class FileItem(val fileId: String?, val url: String?, val name: String, val mime: String?) {
    val isImage: Boolean get() = mime?.startsWith("image/") == true || (mime == null && IMAGE_NAME.containsMatchIn(name))
    fun toJson() = if (fileId != null) jsonOf("kind" to js("file"), "fileId" to js(fileId), "name" to js(name), "mime" to mime?.let(::js))
    else jsonOf("kind" to js("link"), "url" to js(url.orEmpty()), "name" to js(name))

    private companion object { val IMAGE_NAME = Regex("\\.(png|jpe?g|gif|webp|heic|avif)$", RegexOption.IGNORE_CASE) }
}

fun filesOf(value: JsonElement?): List<FileItem> = value.list.orEmpty().mapNotNull { raw ->
    val f = raw.obj ?: return@mapNotNull null
    val name = f["name"].str?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
    when (f["kind"].str) {
        "file" -> f["fileId"].str?.let { FileItem(it, null, name, f["mime"].str) }
        "link" -> f["url"].str?.takeIf { it.startsWith("http://", true) || it.startsWith("https://", true) }?.let { FileItem(null, it, name, null) }
        else -> null
    }
}

/** The text of a title or text value. */
fun plainText(value: JsonElement?): String =
    value.str ?: value.list.orEmpty().joinToString("") { it.obj?.get("text").str.orEmpty() }

fun richText(text: String): JsonElement = if (text.isEmpty()) JsonArray(emptyList()) else JsonArray(listOf(jsonOf("text" to js(text))))
