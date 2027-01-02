import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, type PgTableExtraConfigValue } from "drizzle-orm/pg-core";
import { textC, tsvector } from "../../../db/column-types.ts";
import { teams, workspaces } from "../../workspaces/tables.ts";

export const pages = pgTable(
  "pages",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "restrict" }),
    teamId: text("team_id").notNull(),
    parentType: text("parent_type").notNull(),
    parentPageId: text("parent_page_id"),
    collectionId: text("collection_id"),
    title: text("title").notNull().default(""),
    icon: text("icon"),
    fullWidth: boolean("full_width").notNull().default(false),
    smallText: boolean("small_text").notNull().default(false),
    // PageCover v1 (contracts); read with parsePageCover.
    cover: jsonb("cover"),
    // Set together with the page's `page_locks` row: the body is encrypted and has no `page_docs` row
    locked: boolean("locked").notNull().default(false),
    properties: jsonb("properties").notNull().default({}),
    propVersions: jsonb("prop_versions").notNull().default({}),
    version: integer("version").notNull().default(1),
    position: textC("position").notNull(),
    createdBy: text("created_by").notNull(),
    updatedBy: text("updated_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    trashedAt: timestamp("trashed_at", { withTimezone: true }),
    trashedBy: text("trashed_by"),
    trashedRootId: text("trashed_root_id"),
    titleTsv: tsvector("title_tsv").generatedAlwaysAs(sql`to_tsvector('simple', title)`),
    searchPropsText: text("search_props_text"),
    searchProps: tsvector("search_props").generatedAlwaysAs(sql`to_tsvector('simple', coalesce(search_props_text, ''))`),
  },
  (table): PgTableExtraConfigValue[] => [
    unique("pages_workspace_id_id_uq").on(table.workspaceId, table.id),
    foreignKey({
      columns: [table.workspaceId, table.teamId],
      foreignColumns: [teams.workspaceId, teams.id],
      name: "pages_team_fk",
    }).onDelete("restrict"),
    // NO ACTION (not CASCADE/RESTRICT): checked at statement end, so one DELETE of a parent and its subtree succeeds.
    foreignKey({
      columns: [table.workspaceId, table.parentPageId],
      foreignColumns: [table.workspaceId, table.id],
      name: "pages_parent_fk",
    }).onDelete("no action"),
    // NO ACTION: checked at statement end, so a group purge deletes DB page + collection + rows in one statement.
    foreignKey({
      columns: [table.workspaceId, table.collectionId],
      foreignColumns: [collections.workspaceId, collections.id],
      name: "pages_collection_fk",
    }).onDelete("no action"),
    check("pages_parent_type_chk", sql`${table.parentType} IN ('team', 'page', 'collection', 'template')`),
    check("pages_parent_page_chk", sql`(${table.parentType} = 'page') = (${table.parentPageId} IS NOT NULL)`),
    check("pages_collection_chk", sql`(${table.parentType} IN ('collection', 'template')) = (${table.collectionId} IS NOT NULL)`),
    index("pages_tree_idx").on(table.workspaceId, table.teamId, table.parentPageId, table.position),
    index("pages_rows_idx")
      .on(table.workspaceId, table.collectionId, table.position, table.id)
      .where(sql`${table.collectionId} IS NOT NULL AND ${table.trashedAt} IS NULL`),
    index("pages_trashed_idx")
      .on(table.workspaceId, table.trashedAt)
      .where(sql`${table.trashedAt} IS NOT NULL`),
    index("pages_title_tsv_idx").using("gin", table.titleTsv),
    index("pages_search_props_idx").using("gin", table.searchProps),
  ],
);

// Co-located here (re-exported by `schema/tables.ts`) to avoid a `pages/tables <-> schema/tables` cycle.
export const collections = pgTable(
  "collections",
  {
    workspaceId: text("workspace_id").notNull(),
    id: text("id").notNull(),
    isInline: boolean("is_inline").notNull().default(false),
    description: text("description").notNull().default(""),
    descriptionHidden: boolean("description_hidden").notNull().default(false),
    version: integer("version").notNull().default(1),
    orphanedAt: timestamp("orphaned_at", { withTimezone: true }),
    // Where an inline database's block last sat in its host page (previous sibling, parent) and which view it showed, for restore from Trash.
    anchorAfterBlockId: text("anchor_after_block_id"),
    anchorParentBlockId: text("anchor_parent_block_id"),
    anchorViewId: text("anchor_view_id"),
    sweptAt: timestamp("swept_at", { withTimezone: true }),
    lastConversionAt: timestamp("last_conversion_at", { withTimezone: true }),
    // No FK: readers ignore an id that no longer resolves.
    defaultTemplateId: text("default_template_id"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table): PgTableExtraConfigValue[] => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    foreignKey({
      columns: [table.workspaceId, table.id],
      foreignColumns: [pages.workspaceId, pages.id],
      name: "collections_page_fk",
    }).onDelete("cascade"),
    check("collections_description_chk", sql`char_length(${table.description}) <= 2000`),
  ],
);
