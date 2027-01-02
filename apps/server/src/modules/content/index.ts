export { createPagesPort, pageAccessFacts, pageLocked } from "./pages/access.ts";
export type { PageFacts, PageParentType, PagesPort } from "./pages/access.ts";
export { holdUnlocked } from "./pages/repo.ts";
export { locate, type Located } from "./locate/public.ts";
export { createExternalRefsPort } from "./external-refs/port.ts";
export type { ExternalRef, ExternalRefsPort, RefTarget } from "./external-refs/port.ts";

// Pages, trash, purge.
export {
  createPageOpSupport,
  createPageService,
  createPagesHooks,
  createPurgeTrashHandler,
  pagesRoutes,
  type CreatePageServiceInput,
  type MovePageServiceInput,
  type PageIdInput,
  type PageOpSupport,
  type PageService,
  type PageServiceDeps,
  type PagesAccessChangedHandler,
  type PagesHooks,
  type PagesHooksDeps,
  type PagesRoutesOptions,
  type PatchPageServiceInput,
  type PurgeTrashDeps,
} from "./pages/public.ts";

// Page templates (the gallery; a database's own templates belong to its collection).
export {
  createPageTemplateService,
  pageTemplatesRoutes,
  type ApplyPageTemplateInput,
  type PageTemplateService,
  type PageTemplateServiceDeps,
  type PageTemplatesRoutesOptions,
} from "./page-templates/public.ts";

export {
  createPageLockService,
  pageLocksRoutes,
  type LockCommentsPort,
  type PageLockService,
  type PageLockServiceDeps,
  type PageLocksRoutesOptions,
} from "./page-locks/public.ts";

// Favorites.
export {
  createFavoritesService,
  favoritesRoutes,
  type FavoritesRoutesOptions,
  type FavoritesService,
  type FavoritesServiceDeps,
} from "./favorites/public.ts";

// Page bodies: collaboration, writes, derived blocks, export.
export { createBlockMoveService, type BlockMoveDeps, type BlockMoveService } from "./docs/public.ts";
export { createCollab, MAX_PAYLOAD_BYTES, type Collab, type CollabDeps, type CollabOptions } from "./docs/public.ts";
export { createFlushedDocReader, type FlushedDocReader, type FlushedDocReaderDeps } from "./docs/public.ts";
export {
  createDocWriter,
  type ApplyMarkdownInput,
  type CreateFromBlocksInput,
  type DocWriter,
  type DocWriterDeps,
} from "./docs/write/public.ts";
export {
  createDeriveBlocksHandler,
  createDeriveHooks,
  type BodyDerivedHandler,
  type BodyDerivedPayload,
  type DeriveBlocksDeps,
  type DeriveBlocksHandler,
  type DeriveFilesPort,
  type DeriveHooks,
  type DeriveLog,
} from "./docs/derive/public.ts";
export { createPageMarkdown, type PageMarkdownDeps } from "./docs/export/public.ts";
export { createEditorTracker, recentEditors, type EditorTracker } from "./docs/editors/public.ts";
export { blocksToYDoc } from "./docs/blocks/convert.ts";
export { encodeAttr } from "./docs/markdown/media-attr.ts";
export { purgeWorkspaceContent } from "./purge-workspace.ts";
export { createTeamDeleteHandler } from "./pages/team-delete.ts";
export { blockExcerptKey, getBlockExcerpts, type BlockRef } from "./docs/block-excerpt.ts";

// Page activity.
export {
  ACTIVITY_DEFAULT_LIMIT,
  createPageActivityService,
  pageActivityRoutes,
  type PageActivityInput,
  type PageActivityRoutesOptions,
  type PageActivityService,
  type PageActivityServiceDeps,
} from "./pages/activity/public.ts";

// Search.
export { searchPages } from "./search/public.ts";
export type {
  SearchDb,
  SearchHitRow,
  SearchKind,
  SearchPagesResult,
  SearchParams,
  SearchScope,
  SearchSort,
} from "./search/public.ts";

// Databases: collections, properties, rows, views, embeds.
export {
  collectionsPlugin,
  createCollectionService,
  type CollectionSchemaSummary,
  type CollectionService,
  type CollectionServiceDeps,
  type CollectionsRoutesOptions,
  type GetCollectionInput,
  type PatchCollectionInput,
} from "./collections/public.ts";
export {
  createPropertyService,
  createRelationPairHandler,
  type ReverseCreated,
  getPropertySchemas,
  propertiesPlugin,
  createShownProperty,
  showInTableViews,
  type CreatePropertyInput,
  type PropertiesPluginOptions,
  type PropertySchemaRead,
  type PropertyService,
  type PropertyServiceDeps,
  type RemovePropertyInput,
  type UpdatePropertyInput,
} from "./properties/public.ts";
export {
  createRowService,
  createRelationSyncHandler,
  deriveRowSearchHandler,
  deriveRowSearchJob,
  rowSearchText,
  rowsPlugin,
  SEARCH_PROPS_MAX_BYTES,
  type CreateRowInput,
  type ListRowsInput,
  type PatchRowInput,
  type RowService,
  type RowServiceDeps,
  type RowsPluginOptions,
} from "./rows/public.ts";
export {
  createViewService,
  viewsPlugin,
  type CreateViewServiceInput,
  type DeleteViewServiceInput,
  type MoveViewServiceInput,
  type PutViewServiceInput,
  type ViewService,
  type ViewServiceDeps,
  type ViewsPluginOptions,
} from "./views/public.ts";
export {
  deriveEmbedsJob,
  embedsOnBodyDerived,
  embedsOnPageRestored,
  embedsOnPagesAccessChanged,
  sweepOrphanInlineJob,
  type DeriveEmbedsDeps,
  type EmbedsAccessHookDeps,
  type EmbedsBodyDerivedDeps,
  type SweepOrphanInlineDeps,
} from "./embeds/public.ts";

// Markdown export of a page or a workspace.
export {
  createExportService,
  exportRoutes,
  type ExportRoutesOptions,
  type ExportService,
  type ExportServiceDeps,
} from "./export/public.ts";
