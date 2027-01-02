import * as Y from "yjs";
import { DOC_SCHEMA_VERSION, type PageId, type WorkspaceId } from "@tn/core/contracts";
import type { Db } from "../../../../db/client.ts";
import { scoped } from "../../../../db/scoped.ts";
import { runInTx } from "../../../../db/tx.ts";
import { lockDoc, writeDoc } from "../store/repo.ts";
import { mergeRootGroups } from "./merge-root-groups.ts";

/** One step of the stored document's schema history; `up` edits the Yjs doc in place. */
export type DocMigrationStep = { from: number; to: number; up: (doc: Y.Doc) => void };

/** The steps that bring any older stored doc to `target`. */
export type DocMigrationRegistry = { target: number; steps: readonly DocMigrationStep[] };

/** For a version that only adds nodes. One that edits documents goes into DOC_EDIT_VERSIONS too, which the browser reads */
export const stampOnly = (): void => undefined;

/** v2 only adds the `pageMention` inline, so v1 docs need no edit: the step just stamps the version, which makes
 *  editors older than v2 read-only on the page (they would drop the unknown node). v3 merges extra root block
 *  groups into the first. v4 adds the `callout` block, v5 the `dateMention`
 *  inline and v6 the `video` and `audio` blocks: stamps only, like v2. */
export const DOC_MIGRATIONS: DocMigrationRegistry = {
  target: DOC_SCHEMA_VERSION,
  steps: [
    { from: 1, to: 2, up: stampOnly },
    { from: 2, to: 3, up: mergeRootGroups },
    { from: 3, to: 4, up: stampOnly },
    { from: 4, to: 5, up: stampOnly },
    { from: 5, to: 6, up: stampOnly },
  ],
};

export type DocMigrationDeps = { db: Pick<Db, "pool">; now: () => Date };
export type DocMigrationInput = { workspaceId: WorkspaceId; pageId: PageId; doc: Y.Doc; registry: DocMigrationRegistry };
export type DocMigrationResult = { migrated: boolean; version: number };

function stepsFrom(registry: DocMigrationRegistry, version: number): DocMigrationStep[] {
  const chain: DocMigrationStep[] = [];
  let current = version;
  while (current < registry.target) {
    const step = registry.steps.find((s) => s.from === current);
    if (step === undefined) throw new Error(`no doc migration from schema version ${current}`);
    chain.push(step);
    current = step.to;
  }
  return chain;
}

/**
 * Brings `doc` (loaded from the stored state) up to `registry.target` and stores the result. The page_docs row is
 * locked while the steps run and the write is a compare-and-set on the schema version, so two loads of the same
 * page run each step once; the loser adopts the winner's stored state instead of migrating again.
 */
export async function runDocMigrations(deps: DocMigrationDeps, input: DocMigrationInput): Promise<DocMigrationResult> {
  const { workspaceId, pageId, doc, registry } = input;
  return runInTx(deps.db.pool, async (tx) => {
    const s = scoped(tx, workspaceId);
    const row = await lockDoc(s, pageId);
    if (row === null) throw new Error(`page_docs row missing for ${pageId}`);
    // What is stored now may be newer than what this caller loaded.
    Y.applyUpdate(doc, row.ydoc);
    if (row.schemaVersion >= registry.target) return { migrated: false, version: row.schemaVersion };
    for (const step of stepsFrom(registry, row.schemaVersion)) step.up(doc);
    const won = await writeDoc(s, pageId, {
      ydoc: Y.encodeStateAsUpdate(doc),
      at: deps.now(),
      schemaVersion: registry.target,
      expectedVersion: row.schemaVersion,
    });
    if (!won) throw new Error(`doc migration for ${pageId} lost its compare-and-set`);
    return { migrated: true, version: registry.target };
  });
}
