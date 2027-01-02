import { z } from "zod";
import { TeamKind, TeamRole, TeamVisibility } from "../stored/tenancy.ts";
import { Id, McpFilter, McpSort, Notice, PropertyValues, SchemaEntry, TITLE_MAX } from "./common.ts";
import { McpViewEntry } from "./view.ts";

export const SEARCH_QUERY_MAX = 200;
export const SEARCH_LIMIT_MAX = 25;
export const QUERY_LIMIT_MAX = 100;

export const SearchInput = z
  .strictObject({
    query: z.string().min(1).max(SEARCH_QUERY_MAX),
    workspace_id: Id.optional(),
    limit: z.number().int().min(1).max(SEARCH_LIMIT_MAX).default(10),
    team_id: Id.optional().meta({ description: "Only return matches in this teamspace (see get_teams)" }),
    include_trashed: z.boolean().optional().meta({ description: "Also return matches that are in Trash, marked in_trash" }),
  })
  .meta({ id: "McpSearchInput", description: "Search pages, rows and databases the caller can read" });
export type SearchInput = z.infer<typeof SearchInput>;

export const SearchOutput = z
  .object({
    results: z.array(
      z.object({
        id: Id,
        type: z.enum(["page", "row", "database"]),
        title: z.string().max(TITLE_MAX),
        snippet: z.string(),
        url: z.url(),
        in_trash: z.boolean().optional().meta({ description: "True for a match in Trash; restore it with restore_pages" }),
      }),
    ),
    notice: Notice,
  })
  .meta({ id: "McpSearchOutput", description: "Search hits, best first" });
export type SearchOutput = z.infer<typeof SearchOutput>;

export const FetchInput = z
  .strictObject({ id: Id })
  .meta({ id: "McpFetchInput", description: "Fetch a page, database row, database or view by id" });
export type FetchInput = z.infer<typeof FetchInput>;

export const FetchOutput = z
  .object({
    id: Id,
    type: z.enum(["page", "row", "database", "view"]),
    title: z.string(),
    url: z.url(),
    workspace_id: Id,
    team: z.object({ id: Id, name: z.string(), kind: TeamKind }).optional().meta({ description: "The teamspace that holds the object" }),
    icon: z.string().optional().meta({ description: "The page's (or database's) emoji icon, when it has one" }),
    cover: z
      .object({ kind: z.string(), url: z.string().optional() })
      .optional()
      .meta({ description: "The cover, when there is one. Known kinds: link (with url), file, gallery" }),
    properties: PropertyValues.optional(),
    markdown: z.string().optional(),
    schema: z.array(SchemaEntry).optional(),
    description: z.string().optional().meta({ description: "Databases and views: the database description" }),
    views: z.array(McpViewEntry).optional().meta({ description: "Each view's full settings, in the shape create_view and update_view accept" }),
    in_trash: z.boolean().optional().meta({ description: "True when the object is in Trash; it can be restored" }),
    trash_notice: z.literal("This page is in Trash.").optional(),
    locked: z.boolean().optional().meta({ description: "True when the body is encrypted with a password: it comes without markdown and cannot be edited" }),
    lock_notice: z.string().optional(),
    notice: Notice,
  })
  .meta({ id: "McpFetchOutput", description: "The fetched object: Markdown for pages, schema and views for databases" });
export type FetchOutput = z.infer<typeof FetchOutput>;

export const QueryDatabaseInput = z
  .strictObject({
    database_id: Id,
    view_id: Id.optional(),
    filter: McpFilter.optional(),
    sorts: z.array(McpSort).max(20).optional(),
    limit: z.number().int().min(1).max(QUERY_LIMIT_MAX).default(25),
    cursor: z.string().min(1).max(512).optional(),
  })
  .meta({ id: "McpQueryDatabaseInput", description: "Query a database's rows, optionally through one of its views" });
export type QueryDatabaseInput = z.infer<typeof QueryDatabaseInput>;

export const QueryDatabaseOutput = z
  .object({
    rows: z.array(z.object({ id: Id, title: z.string(), url: z.url(), properties: PropertyValues })),
    next_cursor: z.string().nullable(),
    notice: Notice,
  })
  .meta({ id: "McpQueryDatabaseOutput", description: "One page of rows and the cursor for the next one" });
export type QueryDatabaseOutput = z.infer<typeof QueryDatabaseOutput>;

export const ListWorkspacesInput = z
  .strictObject({})
  .meta({ id: "McpListWorkspacesInput", description: "No input: lists the workspaces the connection can use" });
export type ListWorkspacesInput = z.infer<typeof ListWorkspacesInput>;

export const ListWorkspacesOutput = z
  .object({
    workspaces: z.array(
      z.object({
        id: Id,
        slug: z.string(),
        name: z.string(),
        teams: z.array(z.object({ id: Id, name: z.string(), kind: TeamKind })),
      }),
    ),
  })
  .meta({ id: "McpListWorkspacesOutput", description: "Granted workspaces with the teams visible to the user" });
export type ListWorkspacesOutput = z.infer<typeof ListWorkspacesOutput>;

export const ListUsersInput = z
  .strictObject({ workspace_id: Id.optional() })
  .meta({ id: "McpListUsersInput", description: "List the member names of one workspace" });
export type ListUsersInput = z.infer<typeof ListUsersInput>;

// Names only: no email, no role.
export const ListUsersOutput = z
  .object({ users: z.array(z.object({ id: Id, name: z.string() })) })
  .meta({ id: "McpListUsersOutput", description: "Member ids and display names only" });
export type ListUsersOutput = z.infer<typeof ListUsersOutput>;

export const LIST_PAGES_LIMIT_MAX = 100;

export const GetTeamsInput = z
  .strictObject({
    workspace_id: Id.optional(),
    include_members: z.boolean().optional().meta({ description: "Also return each team's member names and roles" }),
  })
  .meta({ id: "McpGetTeamsInput", description: "List the teamspaces of one workspace that the user can see" });
export type GetTeamsInput = z.infer<typeof GetTeamsInput>;

// Member names and team roles only: no email.
export const GetTeamsOutput = z
  .object({
    teams: z.array(
      z.object({
        id: Id,
        name: z.string(),
        kind: TeamKind,
        visibility: TeamVisibility,
        is_member: z.boolean(),
        role: TeamRole.nullable(),
        member_count: z.number().int().min(0),
        members: z.array(z.object({ id: Id, name: z.string(), role: TeamRole })).optional(),
      }),
    ),
    notice: Notice,
  })
  .meta({ id: "McpGetTeamsOutput", description: "Visible teamspaces, in sidebar order" });
export type GetTeamsOutput = z.infer<typeof GetTeamsOutput>;

export const ListPagesInput = z
  .strictObject({
    team_id: Id.optional().meta({ description: "List the top-level pages of this teamspace" }),
    parent_page_id: Id.optional().meta({ description: "List the pages directly under this page" }),
    workspace_id: Id.optional(),
    limit: z.number().int().min(1).max(LIST_PAGES_LIMIT_MAX).default(50),
    cursor: z.string().min(1).max(512).optional(),
  })
  .refine((v) => (v.team_id === undefined) !== (v.parent_page_id === undefined), {
    message: "Give exactly one of team_id or parent_page_id",
  })
  .meta({ id: "McpListPagesInput", description: "One level of a teamspace's page tree: give team_id or parent_page_id" });
export type ListPagesInput = z.infer<typeof ListPagesInput>;

export const ListPagesOutput = z
  .object({
    pages: z.array(z.object({ id: Id, type: z.enum(["page", "database"]), title: z.string(), url: z.url() })),
    next_cursor: z.string().nullable(),
    notice: Notice,
  })
  .meta({ id: "McpListPagesOutput", description: "Pages in sidebar order and the cursor for the next ones" });
export type ListPagesOutput = z.infer<typeof ListPagesOutput>;
