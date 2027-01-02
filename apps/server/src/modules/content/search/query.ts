import { sql, type SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";
import { PageId, TeamId, type UserId, type WorkspaceId } from "@tn/core/contracts";
import { containsPattern, lastPrefixToken, needsSubstring, substringNeedle } from "./tokens.ts";

// Substring (ILIKE) matches cover what `simple` full-text search cannot (CJK runs, emoji, infixes).
// Follow-up: v1 has no index for them; add pg_trgm GIN indexes if workspaces grow large.

export type SearchKind = "page" | "row" | "all";
export type SearchScope = "live" | "trash";
export type SearchSort = "relevance" | "edited";

export type SearchParams = {
  workspaceId: WorkspaceId;
  teamIds: readonly TeamId[];
  q: string;
  titleOnly: boolean;
  teamId?: TeamId | undefined;
  createdBy?: UserId | undefined;
  editedFrom?: Date | string | undefined;
  editedTo?: Date | string | undefined;
  kind: SearchKind;
  scope: SearchScope;
  sort: SearchSort;
  limit: number;
  offset: number;
};

export type SearchHitRow = {
  pageId: PageId;
  title: string;
  teamId: TeamId;
  parentTitle: string | null;
  snippet: string | null;
  updatedAt: Date;
  kind: "page" | "row";
};

export type SearchPagesResult = {
  hits: SearchHitRow[];
  hasMore: boolean;
};

export type SearchDb = { orm: NodePgDatabase };

const HEADLINE_OPTIONS = "StartSel=\uE000, StopSel=\uE001, MaxFragments=1, MaxWords=24, MinWords=8";
const SNIPPET_SOURCE_MAX_CHARS = 10_000;
const SNIPPET_MAX_CHARS = 1_000;
const WINDOW_LEAD_CHARS = 40;
const WINDOW_TAIL_CHARS = 100;

const RawHitRow = z.object({
  page_id: PageId,
  title: z.string(),
  team_id: TeamId,
  parent_title: z.string().nullable(),
  snippet: z.string().nullable(),
  edited_at: z.coerce.date(),
  kind: z.enum(["page", "row"]),
});

function toIso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function buildFilterClauses(params: SearchParams): SQL[] {
  const teamArray = sql`ARRAY[${sql.join(
    params.teamIds.map((id) => sql`${id}`),
    sql`, `,
  )}]::text[]`;
  const clauses: SQL[] = [
    sql`p.workspace_id = ${params.workspaceId}`,
    sql`p.team_id = ANY(${teamArray})`,
    sql`p.parent_type <> 'template'`,
    params.scope === "trash" ? sql`p.trashed_at IS NOT NULL` : sql`p.trashed_at IS NULL`,
  ];
  if (params.teamId !== undefined) clauses.push(sql`p.team_id = ${params.teamId}`);
  if (params.createdBy !== undefined) clauses.push(sql`p.created_by = ${params.createdBy}`);
  if (params.kind === "page") clauses.push(sql`p.collection_id IS NULL`);
  if (params.kind === "row") clauses.push(sql`p.collection_id IS NOT NULL`);
  if (params.scope === "live") {
    clauses.push(
      sql`(p.collection_id IS NULL OR EXISTS (SELECT 1 FROM pages dbp WHERE dbp.workspace_id = p.workspace_id AND dbp.id = p.collection_id AND dbp.trashed_at IS NULL))`,
    );
  }
  if (params.editedFrom !== undefined) {
    clauses.push(sql`greatest(p.updated_at, d.updated_at) >= ${toIso(params.editedFrom)}::timestamptz`);
  }
  if (params.editedTo !== undefined) {
    clauses.push(sql`greatest(p.updated_at, d.updated_at) <= ${toIso(params.editedTo)}::timestamptz`);
  }
  return clauses;
}

type SubstringMatch = {
  needle: string;
  pattern: string;
  /** Also match body and property text; otherwise titles only. */
  inText: boolean;
};

/** Trash search is title search, so titles there always match by substring. */
function substringMatch(params: SearchParams): SubstringMatch | null {
  const needed = needsSubstring(params.q);
  if (!needed && params.scope !== "trash") return null;
  const needle = substringNeedle(params.q);
  return { needle, pattern: containsPattern(needle), inText: needed && !params.titleOnly };
}

const ilike = (column: SQL, pattern: string): SQL => sql`${column} ILIKE ${pattern} ESCAPE '\\'`;

type MatchSql = { matchSql: SQL; rankSql: SQL; tsHitSql: SQL | null };

function buildMatchAndRank(titleOnly: boolean, prefixTok: string | null, substring: SubstringMatch | null): MatchSql {
  const titleMatch =
    prefixTok === null
      ? sql`p.title_tsv @@ tsq.q`
      : sql`(p.title_tsv @@ tsq.q OR p.title_tsv @@ to_tsquery('simple', ${prefixTok} || ':*'))`;
  const titleRankSql =
    prefixTok === null
      ? sql`ts_rank(p.title_tsv, tsq.q)`
      : sql`greatest(ts_rank(p.title_tsv, tsq.q), ts_rank(p.title_tsv, to_tsquery('simple', ${prefixTok} || ':*')))`;
  const tsMatch = titleOnly ? titleMatch : sql`(${titleMatch} OR d.body_tsv @@ tsq.q OR p.search_props @@ tsq.q)`;
  const rankSql = sql`
    2.0 * ${titleRankSql}
    + coalesce(ts_rank(d.body_tsv, tsq.q), 0.0)
    + 0.5 * coalesce(ts_rank(p.search_props, tsq.q), 0.0)
    + 0.2 / (1.0 + greatest(0.0, EXTRACT(EPOCH FROM (now() - greatest(p.updated_at, d.updated_at))) / 86400.0) / 30.0)
  `;
  if (substring === null) return { matchSql: tsMatch, rankSql, tsHitSql: null };

  const titleSub = ilike(sql`p.title`, substring.pattern);
  const matches = [tsMatch, titleSub];
  if (substring.inText) {
    matches.push(ilike(sql`d.body_text`, substring.pattern), ilike(sql`p.search_props_text`, substring.pattern));
  }
  return {
    matchSql: sql`(${sql.join(matches, sql` OR `)})`,
    rankSql: sql`${rankSql} + CASE WHEN ${titleSub} THEN 2.0 ELSE 0.0 END`,
    tsHitSql: sql`coalesce(${tsMatch}, false)`,
  };
}

function toHitRow(raw: unknown): SearchHitRow {
  const parsed = RawHitRow.parse(raw);
  return {
    pageId: parsed.page_id,
    title: parsed.title,
    teamId: parsed.team_id,
    parentTitle: parsed.parent_title,
    snippet: parsed.snippet === null ? null : parsed.snippet.slice(0, SNIPPET_MAX_CHARS),
    updatedAt: parsed.edited_at,
    kind: parsed.kind,
  };
}

/** A marked window around the first occurrence of `needle` in `column`, for text `ts_headline` cannot mark. */
function windowSql(column: SQL, needle: string): SQL {
  const at = sql`strpos(lower(${column}), lower(${needle}::text))`;
  const length = sql`char_length(${needle}::text)`;
  const from = sql`greatest(1, ${at} - ${WINDOW_LEAD_CHARS}::int)`;
  return sql`substr(${column}, ${from}, ${at} - ${from})
    || ${"\uE000"} || substr(${column}, ${at}, ${length}) || ${"\uE001"}
    || substr(${column}, ${at} + ${length}, ${WINDOW_TAIL_CHARS}::int)`;
}

function buildSnippetSql(titleOnly: boolean, substring: SubstringMatch | null): SQL {
  const windows =
    substring?.inText === true
      ? sql`
      WHEN NOT r.body_matched AND NOT r.props_matched AND r.body_text ILIKE ${substring.pattern} ESCAPE '\\'
        THEN ${windowSql(sql`r.body_text`, substring.needle)}
      WHEN NOT r.body_matched AND NOT r.props_matched AND r.search_props_text ILIKE ${substring.pattern} ESCAPE '\\'
        THEN ${windowSql(sql`r.search_props_text`, substring.needle)}`
      : sql``;
  return sql`
    CASE
      WHEN ${titleOnly} THEN NULL
      ${windows}
      WHEN NOT r.body_matched AND r.props_matched AND coalesce(r.search_props_text, '') <> ''
        THEN ts_headline('simple', left(r.search_props_text, ${SNIPPET_SOURCE_MAX_CHARS}), tsq.q, ${HEADLINE_OPTIONS})
      WHEN r.body_text <> ''
        THEN ts_headline('simple', left(r.body_text, ${SNIPPET_SOURCE_MAX_CHARS}), tsq.q, ${HEADLINE_OPTIONS})
      WHEN coalesce(r.search_props_text, '') <> ''
        THEN ts_headline('simple', left(r.search_props_text, ${SNIPPET_SOURCE_MAX_CHARS}), tsq.q, ${HEADLINE_OPTIONS})
      ELSE NULL
    END
  `;
}

function buildSearchSql(params: SearchParams, limit: number, offset: number): SQL {
  const prefixTok = lastPrefixToken(params.q);
  const filters = buildFilterClauses(params);
  const listing = isRecentlyEdited(params);
  const substring = listing ? null : substringMatch(params);
  const { matchSql, rankSql, tsHitSql } = listing
    ? { matchSql: sql`true`, rankSql: sql`0.0`, tsHitSql: null }
    : buildMatchAndRank(params.titleOnly, prefixTok, substring);
  const whereSql = sql.join([...filters, matchSql], sql` AND `);
  const orderSql =
    params.sort === "edited"
      ? sql`greatest(p.updated_at, d.updated_at) DESC, p.id ASC`
      : tsHitSql === null
        ? sql`rank DESC, edited_at DESC, p.id ASC`
        : sql`${tsHitSql} DESC, rank DESC, edited_at DESC, p.id ASC`;

  return sql`
    WITH tsq AS (
      SELECT websearch_to_tsquery('simple', ${params.q}) AS q
    ),
    ranked AS (
      SELECT
        p.id AS page_id,
        p.workspace_id,
        p.title,
        p.team_id,
        p.parent_page_id,
        p.collection_id,
        CASE WHEN p.collection_id IS NOT NULL THEN 'row' ELSE 'page' END AS kind,
        d.body_text,
        p.search_props_text,
        coalesce(d.body_tsv @@ tsq.q, false) AS body_matched,
        coalesce(p.search_props @@ tsq.q, false) AS props_matched,
        greatest(p.updated_at, d.updated_at) AS edited_at,
        (${rankSql}) AS rank
      FROM pages p
      LEFT JOIN page_docs d ON d.workspace_id = p.workspace_id AND d.page_id = p.id
      CROSS JOIN tsq
      WHERE ${whereSql}
      ORDER BY ${orderSql}
      LIMIT ${limit + 1} OFFSET ${offset}
    ),
    numbered AS (
      SELECT *, row_number() OVER () AS rn FROM ranked
    )
    SELECT
      r.page_id,
      r.title,
      r.team_id,
      parent.title AS parent_title,
      ${buildSnippetSql(params.titleOnly || listing, substring)} AS snippet,
      r.edited_at,
      r.kind
    FROM numbered r
    CROSS JOIN tsq
    LEFT JOIN pages parent ON parent.workspace_id = r.workspace_id AND parent.id = coalesce(r.parent_page_id, r.collection_id)
    ORDER BY r.rn
  `;
}

/** No text, newest edits first: the pages edited last (what Home and Cmd+K show before any visit). */
function isRecentlyEdited(params: SearchParams): boolean {
  return params.q.trim() === "" && params.sort === "edited" && params.scope === "live";
}

/**
 * Full-text search over workspace pages and their derived `page_docs.body_text`, filtered to
 * `teamIds` before ranking (plus a literal substring match where full-text cannot work), with bounded `ts_headline` snippets computed only on the returned page.
 */
export async function searchPages(db: SearchDb, params: SearchParams): Promise<SearchPagesResult> {
  if (params.teamIds.length === 0 || (params.q.trim() === "" && !isRecentlyEdited(params))) {
    return { hits: [], hasMore: false };
  }
  const limit = Math.max(1, Math.trunc(params.limit));
  const offset = Math.max(0, Math.trunc(params.offset));
  const result = await db.orm.execute(buildSearchSql(params, limit, offset));
  const rows = result.rows.map(toHitRow);
  const hasMore = rows.length > limit;
  return { hits: hasMore ? rows.slice(0, limit) : rows, hasMore };
}
