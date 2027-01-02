import { describe, expect, it } from "vitest";
import collabStatelessV1 from "./__fixtures__/collab-stateless/v1.json" with { type: "json" };
import dateValueV1 from "./__fixtures__/date-value/v1.json" with { type: "json" };
import docBlockV1 from "./__fixtures__/doc-block/v1.json" with { type: "json" };
import docBlockV2 from "./__fixtures__/doc-block/v2.json" with { type: "json" };
import docBlockCallout from "./__fixtures__/doc-block/v3-callout.json" with { type: "json" };
import docBlockV5 from "./__fixtures__/doc-block/v5-date.json" with { type: "json" };
import docBlockV6 from "./__fixtures__/doc-block/v6-media.json" with { type: "json" };
import jobDeriveBlocksV1 from "./__fixtures__/job-derive-blocks/v1.json" with { type: "json" };
import jobFileGcV1 from "./__fixtures__/job-file-gc/v1.json" with { type: "json" };
import jobFileThumbnailV1 from "./__fixtures__/job-file-thumbnail/v1.json" with { type: "json" };
import jobPurgeTrashV1 from "./__fixtures__/job-purge-trash/v1.json" with { type: "json" };
import pageCoverFile from "./__fixtures__/page-cover/v1-file.json" with { type: "json" };
import pageCoverGallery from "./__fixtures__/page-cover/v1-gallery.json" with { type: "json" };
import pageCoverLink from "./__fixtures__/page-cover/v1-link.json" with { type: "json" };
import pageLockV1 from "./__fixtures__/page-lock/v1.json" with { type: "json" };
import propertyDefV1Computed from "./__fixtures__/property-def/v1-computed.json" with { type: "json" };
import rowPreviewV1 from "./__fixtures__/row-preview/v1.json" with { type: "json" };
import notionExportTaskList from "./__fixtures__/notion-export/v1-task-list.json" with { type: "json" };
import notionExportPeople from "./__fixtures__/notion-export/v1-people.json" with { type: "json" };
import notionExportRelation from "./__fixtures__/notion-export/v1-relation.json" with { type: "json" };
import propertyDefV1Relation from "./__fixtures__/property-def/v1-relation.json" with { type: "json" };
import propertyDefV1Rollup from "./__fixtures__/property-def/v1-rollup.json" with { type: "json" };
import propertyDefV1RelationUnknown from "./__fixtures__/property-def/v1-relation-unknown-config.json" with { type: "json" };
import propertyValueV1Relation from "./__fixtures__/property-value/v1-relation.json" with { type: "json" };
import viewConfigV1Relation from "./__fixtures__/view-config/v1-relation-filter.json" with { type: "json" };
import storedRowMovedV1 from "./__fixtures__/stored-event/row.moved/v1.json" with { type: "json" };
import wsRowMovedV1 from "./__fixtures__/ws-server-message/row-moved-v1.json" with { type: "json" };
import viewConfigV1BoardCards from "./__fixtures__/view-config/v1-board-cards.json" with { type: "json" };
import viewConfigV1List from "./__fixtures__/view-config/v1-list.json" with { type: "json" };
import viewConfigV1Person from "./__fixtures__/view-config/v1-person-filter.json" with { type: "json" };
import propertyDefV1Unknown from "./__fixtures__/property-def/v1-unknown-members.json" with { type: "json" };
import propertyDefV1 from "./__fixtures__/property-def/v1.json" with { type: "json" };
import propertyDefV1Files from "./__fixtures__/property-def/v1-files.json" with { type: "json" };
import propertyDefV1Person from "./__fixtures__/property-def/v1-person.json" with { type: "json" };
import propertyValueV1Person from "./__fixtures__/property-value/v1-person.json" with { type: "json" };
import propertyValueV1Files from "./__fixtures__/property-value/v1-files.json" with { type: "json" };
import propertyValueV1 from "./__fixtures__/property-value/v1.json" with { type: "json" };
import richTextV1 from "./__fixtures__/rich-text/v1.json" with { type: "json" };
import storedEventV1 from "./__fixtures__/stored-event/v1.json" with { type: "json" };
import themePrefsV1UnstampedBlue from "./__fixtures__/theme-prefs/v1-unstamped-blue.json" with { type: "json" };
import themePrefsV1Unknown from "./__fixtures__/theme-prefs/v1-unknown-members.json" with { type: "json" };
import themePrefsV1 from "./__fixtures__/theme-prefs/v1.json" with { type: "json" };
import viewConfigV1Unknown from "./__fixtures__/view-config/v1-unknown-members.json" with { type: "json" };
import viewConfigV1 from "./__fixtures__/view-config/v1.json" with { type: "json" };
import wsServerMessageV1 from "./__fixtures__/ws-server-message/v1.json" with { type: "json" };
import {
  DateValue,
  DocBlock,
  PageCover,
  PageLockEnvelope,
  ParentType,
  PropertyDef,
  RichText,
  RowPreview,
  ViewConfig,
  parseCollabStateless,
  parseJobPayload,
  parseNotionExport,
  parsePageCover,
  parsePropertyDef,
  parsePropertyValue,
  parseRowPreview,
  parseServerMessage,
  parseStoredEvent,
  parseThemePrefs,
  parseViewConfig,
  serializeViewConfig,
} from "./index.ts";

// __fixtures__ are append-only (team-notes-coding §10). Every new __fixtures__/<schema>/v<N>*.json file
// must be added to the matching list below.

// A tolerant reader that falls back to "unknown" must not do so for any fixture: every fixture is a known shape.
function known<T extends { type: string }>(parse: (raw: unknown) => T): (raw: unknown) => T {
  return (raw) => {
    const parsed = parse(raw);
    if (parsed.type === "unknown") throw new Error(`fixture parsed as unknown: ${JSON.stringify(raw)}`);
    return parsed;
  };
}

const jsonCopy = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

type Fixture = [file: string, docs: unknown[]];

describe.each<[string, (raw: unknown) => unknown, Fixture[]]>([
  ["property-def", parsePropertyDef, [["v1", propertyDefV1], ["v1-unknown-members", propertyDefV1Unknown], ["v1-computed", propertyDefV1Computed], ["v1-files", propertyDefV1Files], ["v1-person", propertyDefV1Person], ["v1-relation", propertyDefV1Relation], ["v1-relation-unknown-config", propertyDefV1RelationUnknown], ["v1-rollup", propertyDefV1Rollup]]],
  ["theme-prefs", parseThemePrefs, [["v1", themePrefsV1], ["v1-unknown-members", themePrefsV1Unknown], ["v1-unstamped-blue", themePrefsV1UnstampedBlue]]],
  ["page-cover", (raw) => PageCover.parse(raw), [["v1-gallery", pageCoverGallery], ["v1-file", pageCoverFile], ["v1-link", pageCoverLink]]],
  ["page-lock", (raw) => PageLockEnvelope.parse(raw), [["v1", pageLockV1]]],
  ["rich-text", (raw) => RichText.parse(raw), [["v1", richTextV1]]],
  ["date-value", (raw) => DateValue.parse(raw), [["v1", dateValueV1]]],
  ["doc-block", (raw) => DocBlock.parse(raw), [["v1", docBlockV1], ["v2", docBlockV2], ["v3-callout", docBlockCallout], ["v5-date", docBlockV5], ["v6-media", docBlockV6]]],
  ["collab-stateless", known(parseCollabStateless), [["v1", collabStatelessV1]]],
  ["ws-server-message", known(parseServerMessage), [["v1", wsServerMessageV1], ["row-moved-v1", wsRowMovedV1]]],
  ["stored-event", parseStoredEvent, [["v1", storedEventV1], ["row.moved/v1", storedRowMovedV1]]],
  ["row-preview", (raw) => RowPreview.parse(raw), [["v1", rowPreviewV1]]],
  ["notion-export", parseNotionExport, [["v1-task-list", [notionExportTaskList]], ["v1-people", [notionExportPeople]], ["v1-relation", notionExportRelation]]],
  ["job-derive-blocks", (raw) => parseJobPayload("derive-blocks", raw), [["v1", jobDeriveBlocksV1]]],
  ["job-purge-trash", (raw) => parseJobPayload("purge-trash", raw), [["v1", jobPurgeTrashV1]]],
  ["job-file-thumbnail", (raw) => parseJobPayload("file-thumbnail", raw), [["v1", jobFileThumbnailV1]]],
  ["job-file-gc", (raw) => parseJobPayload("file-gc", raw), [["v1", jobFileGcV1]]],
])("%s fixtures", (_schema, parse, fixtures) => {
  it.each(fixtures)("%s parses and survives a JSON round trip", (_file, docs) => {
    for (const doc of docs) {
      const parsed = parse(doc);
      expect(parse(jsonCopy(parsed))).toEqual(parsed);
    }
  });
});

describe("page cover and template pages", () => {
  it("the tolerant cover reader returns null for what it cannot read, and a link must be https", () => {
    const bad = [null, undefined, {}, { v: 2, kind: "gallery", id: "a" }, { v: 1, kind: "video" }];
    for (const raw of [...bad, { v: 1, kind: "link", url: "http://example.com/a.png" }]) expect(parsePageCover(raw)).toBeNull();
  });

  it("a page lock with a weak derivation or an odd nonce is refused", () => {
    const [lock] = pageLockV1;
    if (lock === undefined) throw new Error("no page-lock fixture");
    const weak = { ...lock, key: { ...lock.key, kdf: { ...lock.key.kdf, iterations: 1_000 } } };
    const shortNonce = { ...lock, body: { ...lock.body, nonce: "AAEC" } };
    for (const raw of [weak, shortNonce, { ...lock, v: 2 }]) expect(PageLockEnvelope.safeParse(raw).success).toBe(false);
  });

  it("template pages never widen the stored parent type enum", () => {
    expect(ParentType.options).toEqual(["team", "page", "collection"]);
  });
});

describe("view-config fixtures", () => {
  it.each<Fixture>([
    ["v1", viewConfigV1],
    ["v1-unknown-members", viewConfigV1Unknown],
    ["v1-list", viewConfigV1List],
    ["v1-board-cards", viewConfigV1BoardCards],
    ["v1-person-filter", viewConfigV1Person],
    ["v1-relation-filter", viewConfigV1Relation],
  ])("%s parses and parse(serialize(parse(x))) equals parse(x)", (_file, docs) => {
    for (const doc of docs) {
      const parsed = parseViewConfig(doc);
      expect(parseViewConfig(serializeViewConfig(parsed))).toEqual(parsed);
    }
  });

  it.each<Fixture>([
    ["v1", viewConfigV1],
    ["v1-unknown-members", viewConfigV1Unknown],
    ["v1-list", viewConfigV1List],
    ["v1-board-cards", viewConfigV1BoardCards],
    ["v1-person-filter", viewConfigV1Person],
    ["v1-relation-filter", viewConfigV1Relation],
  ])("%s: serialize(parse(x)) equals x, so an old client never rewrites newer values", (_file, docs) => {
    for (const doc of docs) expect(serializeViewConfig(parseViewConfig(doc))).toEqual(doc);
  });

  it("v1 fixtures are valid for the strict writer schema and the tolerant reader finds nothing unsupported", () => {
    for (const doc of [...viewConfigV1, ...viewConfigV1List, ...viewConfigV1BoardCards, ...viewConfigV1Person]) {
      expect(ViewConfig.safeParse(doc).success).toBe(true);
    }
    for (const doc of viewConfigV1Person) {
      expect(parseViewConfig(doc).filter?.filters.map((f) => f.type)).toEqual(["property", "property", "property"]);
    }
  });
});

describe("property-def v1", () => {
  it("covers all 9 property types and every def is strictly valid", () => {
    const defs = propertyDefV1.map((doc) => PropertyDef.parse(doc));
    expect(new Set(defs.map((d) => d.type)).size).toBe(9);
  });
});

describe("computed property defs and row previews", () => {
  it("v1-computed covers the 4 computed types, strictly valid", () => {
    const types = propertyDefV1Computed.map((doc) => PropertyDef.parse(doc).type);
    expect(types).toEqual(["created_time", "last_edited_time", "created_by", "last_edited_by"]);
  });

  it("the tolerant preview reader returns every fixture and null for what it cannot read", () => {
    for (const doc of rowPreviewV1) expect(parseRowPreview(doc)).toEqual(doc);
    for (const raw of [null, {}, { v: 2, kind: "text" }, { v: 1, kind: "video" }]) expect(parseRowPreview(raw)).toBeNull();
  });
});

describe("property-value v1", () => {
  const defs = propertyValueV1.properties.map((doc) => PropertyDef.parse(doc));

  it.each(propertyValueV1.rows.map((row) => [row.id, row.values] as const))("row %s parses", (_id, values) => {
    for (const def of defs) {
      const raw: unknown = Object.entries(values).find(([id]) => id === def.id)?.[1];
      const parsed = parsePropertyValue(def, raw);
      if (def.type === "formula" || raw === null) expect(parsed).toBeNull();
      else expect(parsed).not.toBeNull();
      expect(parsePropertyValue(def, jsonCopy(parsed))).toEqual(parsed);
    }
  });
});

describe("files property-value v1", () => {
  const def = PropertyDef.parse(propertyValueV1Files.property);

  it("reads file and link items unchanged and skips an item kind it does not know", () => {
    for (const value of propertyValueV1Files.values) expect(parsePropertyValue(def, value)).toEqual(value);
    const { stored, read } = propertyValueV1Files.unknownItem;
    expect(parsePropertyValue(def, stored)).toEqual(read);
  });
});

describe("person property-value v1", () => {
  const def = PropertyDef.parse(propertyValueV1Person.property);

  it("reads user ids unchanged and keeps only the readable ones once", () => {
    for (const value of propertyValueV1Person.values) expect(parsePropertyValue(def, value)).toEqual(value);
    const { stored, read } = propertyValueV1Person.unknownItem;
    expect(parsePropertyValue(def, stored)).toEqual(read);
  });
});

describe("relation fixtures", () => {
  const def = PropertyDef.parse(propertyValueV1Relation.property);

  it("reads page ids unchanged and keeps only the readable ones once", () => {
    for (const value of propertyValueV1Relation.values) expect(parsePropertyValue(def, value)).toEqual(value);
    const { stored, read } = propertyValueV1Relation.unknownItem;
    expect(parsePropertyValue(def, stored)).toEqual(read);
  });

  it("a config this version cannot read is an unknown property, and an unknown limit reads as no limit", () => {
    expect(parsePropertyDef(propertyDefV1RelationUnknown[0]).type).toBe("unknown");
    const doc = propertyDefV1Relation[0];
    const parsed = parsePropertyDef({ ...doc, config: { ...doc?.config, limit: "two" } });
    expect(parsed.type === "relation" && parsed.config.limit).toBe("no_limit");
  });
});
