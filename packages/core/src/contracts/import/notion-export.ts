import { RollupFunction } from "../stored/rollup.ts";
import { z } from "zod";
import { OptionColor } from "../stored/colors.ts";
import { RichTextSpan } from "../stored/rich-text.ts";

// Source-agnostic Notion export (fixture files or the Notion API, both mapped to this shape). Importer input only:
// never stored, never on the REST wire. Versioned by `v` so a recorded export stays readable.

const NotionOption = z
  .object({ name: z.string().min(1).max(200), color: OptionColor.catch("default") })
  .meta({ id: "NotionOption", description: "A select/status option of a Notion property" });

const NotionStatusGroup = z
  .object({
    id: z.enum(["to_do", "in_progress", "complete"]),
    name: z.string().max(200),
    options: z.array(NotionOption),
  })
  .meta({ id: "NotionStatusGroup", description: "A status group with its options" });

export const NotionProperty = z
  .object({
    name: z.string().min(1).max(200),
    type: z.enum(["title", "text", "select", "multi_select", "status", "date", "url", "email", "phone", "number", "checkbox", "files", "formula", "created_time", "last_edited_time", "created_by", "last_edited_by", "person", "relation", "rollup", "unsupported"]),
    notionType: z.string().max(100),
    options: z.array(NotionOption).optional(),
    groups: z.array(NotionStatusGroup).optional(),
    defaultOption: z.string().max(200).optional(),
    formula: z.string().max(5_000).optional(),
    /** `relation` only: the database it links, and the property on that side when the link is two-way. */
    relation: z.object({ targetNotionDatabaseId: z.string().min(1).max(100), pairPropertyName: z.string().min(1).max(200).optional() }).optional(),
    /** `rollup` only: the relation property by name, the linked database's property by name, and the calculation. */
    rollup: z.object({ relation: z.string().min(1).max(200), property: z.string().min(1).max(200), function: RollupFunction }).optional(),
  })
  .meta({ id: "NotionProperty", description: "A Notion database property, name-keyed" });
export type NotionProperty = z.infer<typeof NotionProperty>;

export const NotionView = z
  .object({
    id: z.string().min(1).max(100),
    // Notion allows an unnamed view, and types we do not have (gallery, timeline, ...): the mapper handles both.
    name: z.string().max(200),
    type: z.string().min(1).max(100),
    visible: z.array(z.string()).optional(),
    widths: z.record(z.string(), z.number()).optional(),
    // Name-keyed filter tree and friends: mapped (and validated) by the importer's view mapper, not here.
    filter: z.record(z.string(), z.unknown()).optional(),
    sorts: z.array(z.record(z.string(), z.unknown())).optional(),
    groupBy: z.record(z.string(), z.unknown()).optional(),
    quickFilters: z.array(z.record(z.string(), z.unknown())).optional(),
    calendarBy: z.string().optional(),
    cardLayout: z.string().optional(),
    cover: z.object({ type: z.string().max(100), property: z.string().max(200).optional() }).optional(),
    coverSize: z.string().max(100).optional(),
    colorColumns: z.boolean().optional(),
  })
  .meta({ id: "NotionView", description: "A Notion view, name-keyed (schema.json shape)" });
export type NotionView = z.infer<typeof NotionView>;

export const NotionValue = z
  .discriminatedUnion("type", [
    z.object({ type: z.literal("rich_text"), spans: z.array(RichTextSpan) }),
    z.object({ type: z.literal("option"), name: z.string().nullable() }),
    z.object({ type: z.literal("options"), names: z.array(z.string()).max(200) }),
    z.object({ type: z.literal("plain"), value: z.string().nullable() }),
    z.object({
      type: z.literal("date"),
      start: z.string(),
      end: z.string().nullable().optional(),
      isDatetime: z.boolean(),
      timeZone: z.string().nullable().optional(),
    }),
    z.object({ type: z.literal("url"), value: z.string().nullable() }),
    z.object({ type: z.literal("number"), value: z.number().nullable() }),
    z.object({ type: z.literal("checkbox"), value: z.boolean() }),
    // A Notion-hosted URL expires: the importer downloads it. Anything else is kept as a link.
    z.object({ type: z.literal("files"), files: z.array(z.object({ url: z.string().max(4_096), name: z.string().max(1_000) })).max(100) }),
    // Matched to workspace members by email, else by name.
    z.object({
      type: z.literal("people"),
      people: z.array(z.object({ notionId: z.string().max(100), name: z.string().max(500).optional(), email: z.string().max(320).optional() })).max(100),
    }),
    // Notion page ids of the linked rows; resolved to row ids after every database of the import exists.
    z.object({ type: z.literal("relation"), notionPageIds: z.array(z.string().min(1).max(100)).max(100) }),
    z.object({ type: z.literal("empty") }),
  ])
  .meta({ id: "NotionValue", description: "One property value of a Notion row (an unknown `type` is rejected)" });
export type NotionValue = z.infer<typeof NotionValue>;

/** A page or database cover. `file` is an expiring Notion-hosted URL: the importer downloads it. */
const NotionCover = z.object({ type: z.enum(["external", "file"]), url: z.string().max(4_096) });

export const NotionRow = z
  .object({
    id: z.string().min(1).max(100),
    createdTime: z.iso.datetime({ offset: true }),
    lastEditedTime: z.iso.datetime({ offset: true }).optional(),
    props: z.record(z.string(), NotionValue),
    cover: NotionCover.optional(),
  })
  .meta({ id: "NotionRow", description: "A Notion row: id, creation and last edit time, and values keyed by property name" });
export type NotionRow = z.infer<typeof NotionRow>;

const ImportText = z
  .object({
    type: z.literal("text"),
    text: z.string(),
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
    code: z.boolean().optional(),
    strike: z.boolean().optional(),
  })
  .meta({ id: "ImportText", description: "A run of styled text in an imported block" });

export const ImportInline = z
  .union([ImportText, z.object({ type: z.literal("link"), href: z.string(), content: z.array(ImportText) })])
  .meta({ id: "ImportInline", description: "Inline content of an imported block: styled text or a link" });
export type ImportInline = z.infer<typeof ImportInline>;

export type ImportBlock = {
  type: "paragraph" | "heading" | "bulletListItem" | "numberedListItem" | "checkListItem" | "divider" | "image" | "callout" | "unsupported";
  level?: 1 | 2 | 3 | undefined;
  checked?: boolean | undefined;
  content?: ImportInline[] | undefined;
  children?: ImportBlock[] | undefined;
  image?: { kind: "notion-hosted" | "external"; url: string; notionBlockId: string; caption?: string | undefined } | undefined;
  notionType?: string | undefined;
  /** Callout only. */
  icon?: string | undefined;
  textColor?: string | undefined;
  backgroundColor?: string | undefined;
  /** The source block id, so the importer can hang that block's comments on the block it writes. */
  notionBlockId?: string | undefined;
};

export const ImportBlock: z.ZodType<ImportBlock> = z
  .object({
    type: z.enum([
      "paragraph",
      "heading",
      "bulletListItem",
      "numberedListItem",
      "checkListItem",
      "divider",
      "image",
      "callout",
      "unsupported",
    ]),
    level: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
    checked: z.boolean().optional(),
    content: z.array(ImportInline).optional(),
    get children() {
      return z.array(ImportBlock).optional();
    },
    image: z
      .object({
        kind: z.enum(["notion-hosted", "external"]),
        url: z.string(),
        notionBlockId: z.string(),
        caption: z.string().optional(),
      })
      .optional(),
    notionType: z.string().max(100).optional(),
    icon: z.string().max(16).optional(),
    textColor: z.string().max(32).optional(),
    backgroundColor: z.string().max(32).optional(),
    notionBlockId: z.string().max(100).optional(),
  })
  .meta({ id: "ImportBlock", description: "A block of an imported page body (BlockNote-shaped, mapper input)" });

export const NotionTemplate = z
  .object({
    id: z.string().min(1).max(100),
    name: z.string().max(2_000),
    isDefault: z.boolean(),
    icon: z.string().max(16).optional(),
    props: z.record(z.string(), NotionValue),
  })
  .meta({ id: "NotionTemplate", description: "A database template; its body is in `bodies` under its id" });
export type NotionTemplate = z.infer<typeof NotionTemplate>;

export const NotionExport = z
  .object({
    v: z.literal(1),
    source: z.enum(["fixture", "api"]),
    database: z.object({
      id: z.string().min(1).max(100),
      title: z.string().max(500),
      description: z.string().max(5_000).optional(),
      /** The database page's own emoji icon and header cover. */
      icon: z.string().max(16).optional(),
      cover: NotionCover.optional(),
    }),
    properties: z.array(NotionProperty),
    views: z.array(NotionView),
    rows: z.array(NotionRow),
    bodies: z.record(z.string(), z.array(ImportBlock)),
    templates: z.array(NotionTemplate).max(200).optional(),
  })
  .meta({ id: "NotionExportV1", description: "A Notion database export (properties, views, rows, bodies) the importer reads" });
export type NotionExport = z.infer<typeof NotionExport>;

export const parseNotionExport = (raw: unknown): NotionExport => NotionExport.parse(raw);

export const ExternalRefMeta = z
  .object({
    v: z.literal(1),
    notionLastEdited: z.string().optional(),
    /** Stays false on a row without text, so it does not tell whether a run was cut short. */
    bodyWritten: z.boolean().optional(),
    /** Set when the target is created, gone once the run has written everything that belongs to it. */
    unfinished: z.boolean().optional(),
    generation: z.number().int().nonnegative().optional(),
  })
  .meta({ id: "ExternalRefMetaV1", description: "Importer bookkeeping stored in external_refs.meta" });
export type ExternalRefMeta = z.infer<typeof ExternalRefMeta>;

export const parseExternalRefMeta = (raw: unknown): ExternalRefMeta => ExternalRefMeta.parse(raw);
