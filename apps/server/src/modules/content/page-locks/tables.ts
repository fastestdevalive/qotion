import { foreignKey, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { bytea } from "../../../db/column-types.ts";
import { pages } from "../pages/tables.ts";

/** The encrypted body of a locked page. While this row exists the page has no `page_docs` row */
export const pageLocks = pgTable(
  "page_locks",
  {
    pageId: text("page_id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    // PageLockKey v1 (contracts): the data key wrapped with the password
    key: jsonb("key").notNull(),
    // SHA-256 of the secret only an open lock can show; writes without it are refused
    writeHash: bytea("write_hash").notNull(),
    // Of the document inside, which only a browser can read
    schemaVersion: integer("schema_version").notNull(),
    nonce: bytea("nonce").notNull(),
    ciphertext: bytea("ciphertext").notNull(),
    revision: integer("revision").notNull().default(1),
    createdBy: text("created_by").notNull(),
    updatedBy: text("updated_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.pageId],
      foreignColumns: [pages.workspaceId, pages.id],
      name: "page_locks_page_fk",
    }).onDelete("cascade"),
  ],
);
