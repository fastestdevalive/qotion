// Writes native/fixtures/query.json: a database and what Qotion's own query code makes of it. The Android and iOS apps
// have their own query engine, and their tests check it against this file. Run: node apps/server/scripts/native-fixtures.ts
import { mkdirSync, writeFileSync } from "node:fs";
import {
  type PropertyDefParsed,
  type PropertyId,
  RowId,
  UserId,
  parsePropertyDef,
  parseViewConfig,
} from "@tn/core/contracts";
import {
  type QueryContext,
  type QueryRow,
  defaultsFromFilter,
  formatValue,
  formulaToDisplay,
  getValue,
  groupRows,
  matchesFilter,
  matchesSearch,
  runQuery,
  schemaOf,
} from "@tn/core/domain";

const id = (n: number): string => `01950000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const P = { title: 1, text: 2, number: 3, money: 4, percent: 5, select: 6, tags: 7, status: 8, date: 9, check: 10, url: 11, person: 12, relation: 13, files: 14, created: 15, edited: 16, createdBy: 17, rollup: 18, total: 19, label: 20, loop: 21, bad: 22, late: 23, share: 24 };
const O = { low: 101, mid: 102, high: 103, red: 111, blue: 112, green: 113, todo: 121, doing: 122, review: 123, done: 124 };
const U = { ada: 201, grace: 202, stranger: 203 };
const R = (n: number): string => id(300 + n);
const p = (n: number): string => `prop("${id(n)}")`;
const option = (n: number, name: string, color: string) => ({ id: id(n), name, color });

const rawDefs = [
  { type: "title", n: P.title, name: "Name", config: {} },
  { type: "text", n: P.text, name: "Notes", config: {} },
  { type: "number", n: P.number, name: "Count", config: { format: "number" } },
  { type: "number", n: P.money, name: "Price", config: { format: "number_with_commas" } },
  { type: "number", n: P.percent, name: "Progress", config: { format: "percent" } },
  { type: "select", n: P.select, name: "Priority", config: { options: [option(O.low, "Low", "gray"), option(O.mid, "Medium", "yellow"), option(O.high, "High", "red")] } },
  { type: "multi_select", n: P.tags, name: "Tags", config: { options: [option(O.red, "Red, warm", "red"), option(O.blue, "Blue", "blue"), option(O.green, "Green", "green")] } },
  {
    type: "status", n: P.status, name: "Status",
    config: {
      options: [option(O.done, "Done", "green"), option(O.todo, "To do", "gray"), option(O.doing, "Doing", "blue"), option(O.review, "Review", "purple")],
      groups: [{ id: "to_do", name: "To-do", optionIds: [id(O.todo)] }, { id: "in_progress", name: "In progress", optionIds: [id(O.doing), id(O.review)] }, { id: "complete", name: "Complete", optionIds: [id(O.done)] }],
      defaultOptionId: id(O.todo),
    },
  },
  { type: "date", n: P.date, name: "Due", config: {} },
  { type: "checkbox", n: P.check, name: "Paid", config: {} },
  { type: "url", n: P.url, name: "Link", config: {} },
  { type: "person", n: P.person, name: "Owner", config: {} },
  { type: "relation", n: P.relation, name: "Project", config: { targetCollectionId: id(900), limit: "no_limit", pair: null } },
  { type: "files", n: P.files, name: "Files", config: {} },
  { type: "created_time", n: P.created, name: "Created", config: {} },
  { type: "last_edited_time", n: P.edited, name: "Edited", config: {} },
  { type: "created_by", n: P.createdBy, name: "Author", config: {} },
  { type: "rollup", n: P.rollup, name: "Sum", config: { rollupVersion: 1, relationPropertyId: id(P.relation), targetPropertyId: id(950), function: "sum" } },
  { type: "formula", n: P.total, name: "Total", config: { formulaVersion: 1, expression: `round(${p(P.number)} * ${p(P.money)} / 3) - -1` } },
  { type: "formula", n: P.label, name: "Label", config: { formulaVersion: 1, expression: `if(${p(P.check)}, ${p(P.status)} + ": " + ${p(P.tags)}, "open " + ${p(P.number)})` } },
  { type: "formula", n: P.loop, name: "Loop", config: { formulaVersion: 1, expression: `${p(P.loop)} + 1` } },
  { type: "formula", n: P.bad, name: "Bad", config: { formulaVersion: 1, expression: "1 +" } },
  { type: "formula", n: P.late, name: "Late", config: { formulaVersion: 1, expression: `${p(P.date)} < "2026-12-10"` } },
  { type: "formula", n: P.share, name: "Share", config: { formulaVersion: 1, expression: `max(${p(P.number)}, ${p(P.rollup)}, 2) / ${p(P.number)}` } },
].map(({ n, ...def }) => ({ v: 1, id: id(n), ...def }));

const rawRows = [
  { n: 1, title: "Task 10", text: "Ship the <b>beta</b>", number: 4, money: 1234567.891, percent: 50, select: O.high, tags: [O.blue, O.red], status: O.doing, date: { start: "2026-12-09" }, check: true, url: "https://example.com/A", person: [U.ada, U.grace], relation: [R(1), R(2)], rollup: { kind: "number", value: 12.5 } },
  { n: 2, title: "task 2", text: "", number: -2.5, money: 0.1, percent: 0.5, select: O.low, tags: [O.green], status: O.todo, date: { start: "2026-12-10T03:30:00.000Z", zone: "Asia/Tokyo" }, check: false, person: [U.grace], relation: [], rollup: { kind: "number", value: 0.256, format: "percent" } },
  { n: 3, title: "Émile", text: "Beta notes", number: 0, money: 1000, select: O.mid, tags: [], status: O.done, date: { start: "2026-12-07", end: "2026-12-12" }, check: true, person: [U.stranger], relation: [R(3)], rollup: { kind: "none" } },
  { n: 4, title: "", number: 1e21, money: -1234.5678, percent: 12.345, select: 199, tags: [199, O.red], status: O.review, date: { start: "2027-01-31" }, url: "mailto:a@b.co", rollup: { kind: "list", items: ["a", "b"] } },
  { n: 5, title: "apple", text: "x", number: 0.30000000000000004, status: O.todo, date: { start: "2026-12-09T23:30:00Z" }, files: [{ kind: "link", url: "https://example.com/f.png", name: "f.png" }, { kind: "nope" }], person: [], rollup: { kind: "date", value: { start: "2026-12-09" } } },
  { n: 6, title: "Zebra", number: 4, money: 2, select: O.high, status: O.doing, check: false, date: { start: "bad" } },
];

const text = (s: string | undefined) => (s === undefined ? undefined : s === "" ? [] : [{ text: s }]);
const maybe = (n: number | undefined) => (n === undefined ? undefined : id(n));

const rows = rawRows.map((r) => {
  const props: Record<string, unknown> = {
    [id(P.title)]: text(r.title), [id(P.text)]: text(r.text), [id(P.number)]: r.number, [id(P.money)]: r.money, [id(P.percent)]: r.percent,
    [id(P.select)]: maybe(r.select), [id(P.tags)]: r.tags?.map(id), [id(P.status)]: maybe(r.status), [id(P.date)]: r.date, [id(P.check)]: r.check,
    [id(P.url)]: r.url, [id(P.person)]: r.person?.map(id), [id(P.relation)]: r.relation, [id(P.files)]: r.files,
  };
  for (const key of Object.keys(props)) if (props[key] === undefined) delete props[key];
  return {
    id: R(r.n), createdAt: `2026-12-0${r.n}T12:00:00.000Z`, createdBy: id(r.n % 2 === 0 ? U.ada : U.grace),
    ...(r.n === 2 ? { lastEditedAt: "2026-12-08T08:00:00.000Z", lastEditedBy: id(U.ada) } : {}),
    props, rollups: r.rollup === undefined ? {} : { [id(P.rollup)]: r.rollup },
  };
});

const people = new Map([[UserId.parse(id(U.ada)), "Ada Lovelace"], [UserId.parse(id(U.grace)), "Grace Hopper"]]);
const related = new Map([[RowId.parse(R(1)), "Website"], [RowId.parse(R(3)), "App 2"]]);
const now = "2026-12-09T20:00:00.000Z";
const zone = "America/Denver";
const ctx: QueryContext = { now: new Date(now), zone, weekStart: 1, me: UserId.parse(id(U.ada)), people, related };

const defs = rawDefs.map((d) => parsePropertyDef(d)) as PropertyDefParsed[];
const schema = schemaOf(defs);
const queryRows: QueryRow[] = rows.map((r) => ({
  id: RowId.parse(r.id), createdTime: r.createdAt, createdBy: UserId.parse(r.createdBy),
  ...(r.lastEditedAt === undefined ? {} : { lastEditedTime: r.lastEditedAt, lastEditedBy: UserId.parse(r.lastEditedBy) }),
  props: r.props as QueryRow["props"], computed: r.rollups as QueryRow["computed"],
}));
const order = (list: readonly QueryRow[]) => list.map((r) => queryRows.indexOf(r) + 1);

const rule = (n: number, operator: string, value?: unknown) => ({ type: "property", propertyId: id(n), operator, ...(value === undefined ? {} : { value }) });
const exact = (value: unknown) => ({ type: "exact", value });
const opt = (n: number) => ({ type: "option", optionId: id(n) });
const all = (...filters: unknown[]) => ({ type: "group", operator: "and", filters });
const any = (...filters: unknown[]) => ({ type: "group", operator: "or", filters });
const strings = ["string_is", "string_is_not", "string_contains", "string_does_not_contain", "string_starts_with", "string_ends_with"];
const numbers = ["number_equals", "number_does_not_equal", "number_greater_than", "number_greater_than_or_equal_to", "number_less_than", "number_less_than_or_equal_to"];
const days = ["date_is", "date_is_before", "date_is_after", "date_is_on_or_before", "date_is_on_or_after"];
const relative = ["today", "tomorrow", "yesterday", "one_week_ago", "one_week_from_now", "one_month_ago", "one_month_from_now"];
const ranges = ["this_week", "past_week", "next_week", "this_month", "past_month", "next_month"];

const filters: unknown[] = [
  ...strings.flatMap((op) => [all(rule(P.title, op, exact("TASK 2"))), all(rule(P.text, op, exact("beta"))), all(rule(P.label, op, exact("open 4"))), all(rule(P.rollup, op, exact("a")))]),
  ...numbers.flatMap((op) => [all(rule(P.number, op, exact(4))), all(rule(P.total, op, exact(1))), all(rule(P.rollup, op, exact(12.5))), all(rule(P.number, op))]),
  ...days.flatMap((op) => [...relative.map((value) => all(rule(P.date, op, { type: "relative", value }))), all(rule(P.date, op, exact("2026-12-09"))), all(rule(P.created, op, exact("2026-12-03"))), all(rule(P.rollup, op, exact("2026-12-09"))), all(rule(P.date, op, exact("2026-12-10T03:30:00.000Z")))]),
  ...ranges.map((value) => all(rule(P.date, "date_is_within", { type: "range", value }))),
  ...Object.values(P).flatMap((n) => [all(rule(n, "is_empty")), all(rule(n, "is_not_empty"))]),
  ...["enum_is", "enum_is_not"].flatMap((op) => [all(rule(P.select, op, opt(O.high))), all(rule(P.tags, op, opt(O.red))), all(rule(P.select, op, opt(199))), all(rule(P.select, op))]),
  ...["status_is", "status_is_not"].flatMap((op) => [all(rule(P.status, op, opt(O.doing))), all(rule(P.status, op, opt(199)))]),
  ...["to_do", "in_progress", "complete"].map((groupId) => all(rule(P.status, "status_is_group", { type: "status_group", groupId }))),
  ...["checkbox_is", "checkbox_is_not"].flatMap((op) => [all(rule(P.check, op, exact(true))), all(rule(P.check, op, exact(false)))]),
  ...["person_is", "person_is_not"].flatMap((op) => [all(rule(P.person, op, { type: "me" })), all(rule(P.person, op, { type: "user", userId: id(U.grace) })), all(rule(P.createdBy, op, { type: "me" }))]),
  ...["relation_contains", "relation_does_not_contain"].flatMap((op) => [all(rule(P.relation, op, { type: "row", rowId: R(3) })), all(rule(P.relation, op))]),
  any(rule(P.select, "enum_is", opt(O.high)), rule(P.select, "enum_is", opt(199))),
  any(rule(P.select, "enum_is", opt(199)), rule(P.select, "enum_is", opt(198))),
  any(rule(P.select, "enum_is", opt(O.low)), all(rule(P.status, "status_is", opt(O.doing)), rule(P.check, "checkbox_is", exact(true)))),
  all(rule(999, "is_empty"), rule(P.number, "number_greater_than", exact(1))),
  any(rule(999, "is_empty"), any(rule(999, "is_empty"))),
  all({ type: "property", propertyId: id(P.number), operator: "from_the_future", value: 4 }, rule(P.check, "checkbox_is", exact(true))),
  all(),
];

const parseFilter = (filter: unknown) => parseViewConfig({ v: 1, id: id(800), name: "View", type: "table", filter }).filter;

const directions = ["ascending", "descending"] as const;
const sorts = [
  ...Object.values(P).flatMap((n) => directions.map((direction) => [{ propertyId: id(n), direction }])),
  [{ propertyId: id(P.select), direction: "descending" }, { propertyId: id(P.title), direction: "ascending" }],
  [{ propertyId: id(999), direction: "ascending" }, { propertyId: id(P.number), direction: "ascending" }],
];
const groups = [P.select, P.status, P.number, P.check, P.text, P.url, P.date].flatMap((n) =>
  [false, true].flatMap((hideEmpty) => (["manual", "descending"] as const).map((sort) => ({ propertyId: id(n), hideEmpty, sort }))));
const searches = ["beta", "HIGH", "red,", "example", "f.png", "doing", "  task ", "nothing", ""];
const statusDefault = { [id(P.status)]: id(O.todo) };

const out = {
  defs: rawDefs, rows, people: Object.fromEntries(people), related: Object.fromEntries(related), now, zone, weekStart: 1, me: ctx.me,
  values: queryRows.map((r) => Object.fromEntries(defs.map((d) => [d.id, getValue(r, d.id, schema)]))),
  texts: queryRows.map((r) => Object.fromEntries(defs.map((d) => [d.id, formatValue(d, getValue(r, d.id, schema), { zone, people, related })]))),
  filters: filters.map((raw) => {
    const filter = parseFilter(raw);
    return { filter: raw, rows: order(queryRows.filter((r) => matchesFilter(r, filter, { schema, ctx }))), defaults: defaultsFromFilter(filter, schema, { ...ctx, under: statusDefault }) };
  }),
  under: statusDefault,
  sorts: sorts.map((s) => ({ sorts: s, rows: order(runQuery(queryRows, schema, { sorts: s as never, ctx })) })),
  groups: groups.map((g) => ({ group: g, groups: groupRows(queryRows, g as never, { schema, zone }).map((x) => ({ key: x.key, value: x.value ?? null, rows: order(x.rows) })) })),
  searches: searches.map((q) => ({ q, rows: order(queryRows.filter((r) => matchesSearch(r, q, schema))) })),
  displayed: formulaToDisplay(`round(${p(P.number)}) + ${p(999)}`, (pid: PropertyId) => schema.get(pid)?.name),
};
mkdirSync("native/fixtures", { recursive: true });
writeFileSync("native/fixtures/query.json", `${JSON.stringify(out, null, 1)}\n`);
console.log(`${out.filters.length} filters, ${out.sorts.length} sorts, ${out.groups.length} groupings`);
