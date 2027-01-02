import { DOC_SCHEMA_VERSION, needsDocUpgrade } from "@tn/core/contracts";

export const NEWER_EDITOR = "This page was edited with a newer version of the app. Reload to go on.";
export const OLDER_BODY = "This text was saved by an older version of the app, and this version can't read it yet.";

/**
 * Refuses a body this editor would damage. Only the server can upgrade documents, and it cannot read this one: saved
 * under the newest version without that upgrade, it would never get it
 */
export function assertBodyVersion(version: number): void {
  if (version > DOC_SCHEMA_VERSION) throw new Error(NEWER_EDITOR);
  if (needsDocUpgrade(version)) throw new Error(OLDER_BODY);
}
