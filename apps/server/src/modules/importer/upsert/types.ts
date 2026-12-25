import type {
  CollectionBundle,
  CollectionId,
  ImportReport,
  NotionExport,
  OptionId,
  PageCover,
  PageId,
  PropertyDef,
  PropertyId,
  RowId,
  TeamId,
  ViewConfig,
  WorkspaceId,
} from "@tn/core/contracts";
import type { ServiceCtx } from "../../../db/ctx.ts";
import type { Member } from "../map/member.ts";
import type { createCommentsService } from "../../comments/index.ts";
import type { Fetch } from "../../../infra/fetch/port.ts";
import type { ExternalRef, ExternalRefsPort } from "../../content/index.ts";
import type {
  CollectionService,
  DocWriter,
  PageService,
  PagesPort,
  PropertyService,
  RowService,
  ViewService,
} from "../../content/index.ts";
import type { FileIngest } from "../../files/index.ts";
import type { WorkspaceAccess } from "../../workspaces/index.ts";

export type TargetState = "live" | "trashed" | "missing";

export type Counts = ImportReport["properties"];

export type UnsupportedItem = ImportReport["unsupported"][number];

export type RefBook = {
  collections: Map<string, ExternalRef>;
  properties: Map<string, ExternalRef>;
  options: Map<string, ExternalRef>;
  views: Map<string, ExternalRef>;
  rows: Map<string, ExternalRef>;
  files: Map<string, ExternalRef>;
};

/** A property as it exists (or will exist) in Qotion, keyed by its Notion name. */
export type PropertyTarget = {
  id: PropertyId;
  def: PropertyDef;
  /** Null for a create planned by a dry run. */
  version: number | null;
  optionIdsByName: ReadonlyMap<string, OptionId>;
  /** Person properties only: who Notion people can be matched to. */
  members?: readonly Member[];
};

export type PropertyTargets = Map<string, PropertyTarget>;

/** The content-module surface the importer drives; every member is a real service `op`. */
export type ImportContent = {
  collections: Pick<CollectionService, "create" | "get" | "patch" | "createTemplate" | "setDefaultTemplate">;
  properties: Pick<PropertyService, "create" | "update">;
  views: Pick<ViewService, "create" | "update" | "move">;
  rows: Pick<RowService, "list" | "create" | "patch">;
  docs: Pick<DocWriter, "createFromBlocks">;
  /** Row pages' covers; templates' icons and titles. */
  pages: Pick<PageService, "get" | "patch">;
};

/** The comment ops the importer drives (`silent` writes notify nobody). */
export type ImportComments = Pick<ReturnType<typeof createCommentsService>, "createThread" | "reply" | "listThreads">;

export type ImportServiceDeps = {
  /** Absent: comments are not imported. */
  comments?: ImportComments;
  content: ImportContent;
  pages: PagesPort;
  externalRefs: ExternalRefsPort;
  files: { ingest: FileIngest["ingest"] };
  fetch: Fetch;
  access: Pick<WorkspaceAccess, "accessFacts">;
  /** The workspace's members, to match Notion people; absent: nobody matches. */
  members?: (workspaceId: WorkspaceId) => Promise<Member[]>;
  now: () => Date;
  newId: () => string;
};

export type RowOutcome = {
  notionRowId: string;
  externalId: string;
  state: TargetState;
  /** This run is the one to write its body, cover and files: a new row, or a `resumed` one. */
  created: boolean;
  /** Created by an earlier run that stopped before its end: only what is still empty is written. */
  resumed: boolean;
  /** An earlier run wrote its body. */
  bodyWritten: boolean;
  generation: number;
  /** Null while a row is only planned (dry run). */
  rowId: RowId | null;
  /** The cover a live row has now. */
  cover?: PageCover | undefined;
};

export type ImportInputs = {
  export: NotionExport;
  workspaceId: WorkspaceId;
  teamId: TeamId;
  dryRun: boolean;
  refreshBodies: boolean;
  refreshViews: boolean;
};

export type CollectionPlan = {
  action: "create" | "update" | "skip";
  collectionId: CollectionId | null;
  pageId: PageId | null;
  bundle: CollectionBundle | null;
  generation: number;
  warning: string | null;
};

export type ImportRunContext = {
  ctx: ServiceCtx;
  deps: ImportServiceDeps;
  input: ImportInputs;
  refBook: RefBook;
  runId: string;
};

export type BodyPlan = {
  written: number;
  skipped: number;
  files: ImportReport["files"];
  unsupported: UnsupportedItem[];
  warnings: string[];
};

export type PropertyPlanResult = {
  counts: Counts;
  options: Counts;
  unsupported: UnsupportedItem[];
  warnings: string[];
  byName: PropertyTargets;
  planned: {
    creates: Array<{ name: string; def: PropertyDef; generation: number }>;
    updates: Array<{ name: string; def: PropertyDef; generation: number }>;
    unchanged: Array<{ name: string }>;
    title: { name: string; id: PropertyId; version: number | null; rename: boolean } | null;
    trashed: Array<{ name: string }>;
  };
};

export type ViewPlanEntry = {
  notionId: string;
  name: string;
  action: "create" | "update" | "unchanged";
  generation: number;
  targetId: string | null;
  version: number | null;
  config: ViewConfig;
};

export type ViewPlan = {
  counts: Counts;
  unsupported: UnsupportedItem[];
  warnings: string[];
  entries: ViewPlanEntry[];
};

export type RowPlanEntry = {
  notionRowId: string;
  externalId: string;
  action: "create" | "update" | "unchanged" | "skip";
  resumed: boolean;
  bodyWritten: boolean;
  generation: number;
  rowId: RowId | null;
  props: Record<PropertyId, unknown>;
  changed: Record<PropertyId, unknown>;
  cover?: PageCover | undefined;
  /** Notion's instants, set on creates only. */
  times?: { createdTime: string; lastEditedTime: string | undefined } | undefined;
};

export type RowPlan = {
  counts: Counts;
  warnings: string[];
  entries: RowPlanEntry[];
};
