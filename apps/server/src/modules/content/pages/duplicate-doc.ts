import { and, eq } from "drizzle-orm";
import * as Y from "yjs";
import {
  CollectionId,
  DOC_FRAGMENT,
  DOC_SCHEMA_VERSION,
  PropertyId,
  ViewConfig,
  ViewId,
  type FilterGroup,
  type FilterRule,
  type PageId,
} from "@tn/core/contracts";
import type { Scoped } from "../../../db/scoped.ts";
import { seedDocState } from "../docs/seed.ts";
import { pageDocs } from "../docs/tables.ts";
import { holdUnlocked } from "./repo.ts";

export type InlineDbMap = ReadonlyMap<CollectionId, { collectionId: CollectionId; viewIdMap: ReadonlyMap<ViewId, ViewId> }>;
export type LinkedViewMap = ReadonlyMap<ViewId, ViewId>;

function rewriteDatabaseViewEl(
  item: Y.XmlElement,
  inlineDbMap: InlineDbMap,
  linkedViewMap: LinkedViewMap,
): boolean {
  const dbRaw = item.getAttribute("databaseId");
  const viewRaw = item.getAttribute("viewId");
  const dbParsed = CollectionId.safeParse(dbRaw);
  const inline = dbParsed.success ? inlineDbMap.get(dbParsed.data) : undefined;
  if (inline !== undefined) {
    item.setAttribute("databaseId", inline.collectionId);
    const viewParsed = ViewId.safeParse(viewRaw);
    const mappedView = viewParsed.success ? inline.viewIdMap.get(viewParsed.data) : undefined;
    if (mappedView !== undefined) item.setAttribute("viewId", mappedView);
    return true;
  }
  const viewParsed = ViewId.safeParse(viewRaw);
  const mappedLinked = viewParsed.success ? linkedViewMap.get(viewParsed.data) : undefined;
  if (mappedLinked === undefined) return false;
  item.setAttribute("viewId", mappedLinked);
  return true;
}

function rewriteXmlChildren(
  items: readonly (Y.XmlElement | Y.XmlText | Y.XmlHook)[],
  inlineDbMap: InlineDbMap,
  linkedViewMap: LinkedViewMap,
): boolean {
  let changed = false;
  for (const item of items) {
    if (!(item instanceof Y.XmlElement)) continue;
    if (item.nodeName === "databaseView" && rewriteDatabaseViewEl(item, inlineDbMap, linkedViewMap)) {
      changed = true;
    }
    if (rewriteXmlChildren(item.toArray(), inlineDbMap, linkedViewMap)) changed = true;
  }
  return changed;
}

/**
 * Clones `sourcePageId`'s `page_docs` row onto `targetPageId`, rewriting any `databaseView`
 * pointers that belong to duplicated inline databases or duplicated linked views.
 */
export async function clonePageDoc(
  s: Scoped,
  o: {
    sourcePageId: PageId;
    targetPageId: PageId;
    inlineDbMap: InlineDbMap;
    linkedViewMap: LinkedViewMap;
    at: Date;
  },
): Promise<void> {
  // The key opens this page's body only, so an encrypted body cannot be copied
  await holdUnlocked(s, [o.sourcePageId]);
  const [src] = await s.tx.orm
    .select({ ydoc: pageDocs.ydoc, schemaVersion: pageDocs.schemaVersion })
    .from(pageDocs)
    .where(and(eq(pageDocs.workspaceId, s.workspaceId), eq(pageDocs.pageId, o.sourcePageId)))
    .limit(1);

  const schemaVersion = src?.schemaVersion ?? DOC_SCHEMA_VERSION;
  let ydoc: Buffer = src !== undefined ? Buffer.from(src.ydoc) : seedDocState();

  if (src !== undefined && (o.inlineDbMap.size > 0 || o.linkedViewMap.size > 0)) {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, src.ydoc);
    const fragment = doc.getXmlFragment(DOC_FRAGMENT);
    if (rewriteXmlChildren(fragment.toArray(), o.inlineDbMap, o.linkedViewMap)) {
      ydoc = Buffer.from(Y.encodeStateAsUpdate(doc));
    }
  }

  await s.tx.orm.insert(pageDocs).values({
    pageId: o.targetPageId,
    workspaceId: s.workspaceId,
    ydoc,
    schemaVersion,
    updatedAt: o.at,
  });
}

function mapProp(id: PropertyId, map: ReadonlyMap<PropertyId, PropertyId>): PropertyId {
  return map.get(id) ?? id;
}

function remapFilterNode(
  node: FilterRule | FilterGroup,
  map: ReadonlyMap<PropertyId, PropertyId>,
): FilterRule | FilterGroup {
  if (node.type === "property") {
    return { ...node, propertyId: mapProp(node.propertyId, map) };
  }
  return {
    ...node,
    filters: node.filters.map((c) => remapFilterNode(c, map)),
  };
}

/** Remaps `ViewConfig` id and all `PropertyId` references when duplicating a collection's schema. */
export function remapViewConfigProperties(
  rawConfig: unknown,
  newViewId: ViewId,
  propIdMap: ReadonlyMap<PropertyId, PropertyId>,
): ViewConfig {
  const cfg = ViewConfig.parse(rawConfig);
  const widths: Record<PropertyId, number> = {};
  for (const [k, v] of Object.entries(cfg.widths)) {
    const parsedKey = PropertyId.safeParse(k);
    if (!parsedKey.success) continue;
    const mapped = propIdMap.get(parsedKey.data) ?? parsedKey.data;
    widths[mapped] = v;
  }
  return ViewConfig.parse({
    ...cfg,
    id: newViewId,
    visible: cfg.visible.map((id) => mapProp(id, propIdMap)),
    widths,
    sorts: cfg.sorts.map((sort) => ({ ...sort, propertyId: mapProp(sort.propertyId, propIdMap) })),
    ...(cfg.group === undefined ? {} : { group: { ...cfg.group, propertyId: mapProp(cfg.group.propertyId, propIdMap) } }),
    ...(cfg.calendarBy === undefined ? {} : { calendarBy: mapProp(cfg.calendarBy, propIdMap) }),
    ...(cfg.cardPreview?.propertyId === undefined
      ? {}
      : { cardPreview: { ...cfg.cardPreview, propertyId: mapProp(cfg.cardPreview.propertyId, propIdMap) } }),
    ...(cfg.filter === undefined
      ? {}
      : {
          filter: {
            ...cfg.filter,
            filters: cfg.filter.filters.map((c) => remapFilterNode(c, propIdMap)),
          },
        }),
    quickFilters: cfg.quickFilters.map((qf) => ({ ...qf, propertyId: mapProp(qf.propertyId, propIdMap) })),
  });
}
