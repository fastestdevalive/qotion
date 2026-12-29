import { describe, expect, it } from "vitest";
import { z } from "zod";
import * as contracts from "./index.ts";

// Every exported schema needs a registry id: OpenAPI components and future JSON-schema exports use it.
const schemas: Array<[string, z.ZodType]> = [];
for (const [name, value] of Object.entries(contracts)) if (value instanceof z.ZodType) schemas.push([name, value]);

// Path/query parameter schemas are inlined into the spec: @fastify/swagger cannot resolve a $ref there, so
// they carry no registry id (description and examples stay).
const INLINE_PARAMS = new Set([
  "GoogleCallbackQuery",
  "TestOutboxQuery",
  "WorkspaceParams",
  "PageIdParam",
  "FileIdParam",
  "WorkspacePageParams",
  "WorkspaceFileParams",
  "TrashQuery",
  "SearchQuery",
  "UploadTokenQuery",
  "IfMatchHeaders",
  "ConsentIdParam",
  "ApiTokenIdParam",
  "ThreadIdParam",
  "CommentIdParam",
  "ListThreadsQuery",
  "MentionableQuery",
  "NotificationIdParam",
  "ListNotificationsQuery",
  "WorkspaceQuery",
  "NotificationPageParam",
  "PushStatusQuery",
  "InvitationIdParam",
  "PasskeyIdParam",
  "SessionIdParam",
  "AdminUserIdParam",
  "GetNotificationQuery",
  "ListPageTemplatesQuery",
  "PageTemplateId",
]);

describe("contracts registry", () => {
  it("exports schemas", () => {
    expect(schemas.length).toBeGreaterThan(30);
  });

  it.each(schemas.filter(([name]) => !INLINE_PARAMS.has(name)))("%s has a registry id", (_name, schema) => {
    expect(z.globalRegistry.get(schema)?.id).toEqual(expect.any(String));
  });

  it.each([...INLINE_PARAMS])("%s is inlined: it has no registry id", (name) => {
    const entry = schemas.find(([n]) => n === name);
    expect(entry).toBeDefined();
    expect(z.globalRegistry.get(entry![1])?.id).toBeUndefined();
  });

  it.each(schemas)("%s has no anonymous JSON Schema component", (_name, schema) => {
    const json = JSON.stringify(z.toJSONSchema(schema, { unrepresentable: "any" }));
    expect(json).not.toMatch(/"(def-|__schema)\d+"|#\/\$defs\/(def-|__schema)\d+/);
  });

  it("registry ids are unique across exported schemas", () => {
    const byId = new Map<string, z.ZodType>();
    for (const [name, schema] of schemas) {
      const id = z.globalRegistry.get(schema)?.id;
      if (id === undefined) continue;
      const seen = byId.get(id);
      // RowId is an alias of PageId: the same schema under two export names.
      expect(seen === undefined || seen === schema, `duplicate id ${id} on ${name}`).toBe(true);
      byId.set(id, schema);
    }
  });
});
