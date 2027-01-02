// The slash menu's items in Notion's order: BlockNote's defaults (renamed and regrouped), "Page", and the
// database commands. Items of one group stay together, so group headers (and their React keys) are unique.
import type { DefaultReactSuggestionItem } from "@blocknote/react";
import { createElement } from "react";
import type { ReactElement } from "react";
import { IconArrowUpRight, IconBoard, IconCalendar, IconDatabase, IconList, IconPage, IconTable } from "../../../../common/ui/Icons.tsx";
import { type DatabaseSlashHost, databaseSlashItems } from "./slash.ts";

const BASIC = "Basic blocks";
const MEDIA = "Media";
const INLINE = "Inline";
const PAGE = "page";
const LINK_TO_PAGE = "link_to_page";

/** Notion's block type names, shared by the slash menu, the toolbar's type select and "Turn into". */
export const BLOCK_LABELS = {
  paragraph: "Text",
  heading: "Heading 1",
  heading_2: "Heading 2",
  heading_3: "Heading 3",
  bullet_list: "Bulleted list",
  numbered_list: "Numbered list",
  check_list: "To-do list",
  toggle_list: "Toggle list",
  quote: "Quote",
  code_block: "Code",
} as const;

/** BlockNote's toolbar select reads its names from the slash menu's dictionary titles. */
export function applyBlockLabels(dictionary: { slash_menu: Record<keyof typeof BLOCK_LABELS, { title: string }> }): void {
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the keys of a const object
  for (const key of Object.keys(BLOCK_LABELS) as Array<keyof typeof BLOCK_LABELS>) {
    dictionary.slash_menu[key].title = BLOCK_LABELS[key];
  }
}

interface CaretTransaction {
  selection: { $from: { nodeBefore: { isText: boolean; text?: string; type: { name: string } } | null } };
}

/** `/` opens the menu only at a word start (line start or after whitespace), so "1/2" and "and/or" stay text. */
export function shouldOpenSlashMenu(tr: CaretTransaction): boolean {
  const before = tr.selection.$from.nodeBefore;
  if (before === null) return true;
  if (before.isText) return /\s$/.test(before.text ?? "");
  return before.type.name === "hardBreak";
}

/** BlockNote item keys in menu order, with the group and the label that replaces BlockNote's. */
const ORDER: ReadonlyArray<{ key: string; group: string; title?: string; aliases?: string[] }> = [
  { key: "paragraph", group: BASIC, title: BLOCK_LABELS.paragraph, aliases: ["text"] },
  { key: PAGE, group: BASIC },
  { key: LINK_TO_PAGE, group: BASIC },
  { key: "check_list", group: BASIC, title: BLOCK_LABELS.check_list, aliases: ["todo", "to-do", "to do"] },
  { key: "heading", group: BASIC, title: BLOCK_LABELS.heading },
  { key: "heading_2", group: BASIC, title: BLOCK_LABELS.heading_2 },
  { key: "heading_3", group: BASIC, title: BLOCK_LABELS.heading_3 },
  { key: "table", group: BASIC },
  { key: "bullet_list", group: BASIC, title: BLOCK_LABELS.bullet_list },
  { key: "numbered_list", group: BASIC, title: BLOCK_LABELS.numbered_list },
  { key: "toggle_list", group: BASIC, title: BLOCK_LABELS.toggle_list },
  { key: "quote", group: BASIC, title: BLOCK_LABELS.quote },
  { key: "callout", group: BASIC },
  { key: "divider", group: BASIC },
  { key: "toggle_heading", group: BASIC },
  { key: "toggle_heading_2", group: BASIC },
  { key: "toggle_heading_3", group: BASIC },
  { key: "code_block", group: BASIC, title: BLOCK_LABELS.code_block, aliases: ["code block"] },
  { key: "page_break", group: BASIC },
  { key: "emoji", group: BASIC },
  { key: "image", group: MEDIA },
  { key: "video", group: MEDIA },
  { key: "audio", group: MEDIA },
  { key: "file", group: MEDIA },
];

/** BlockNote spreads its item `key` into the React item, although the React type leaves it out. */
export function itemKey(item: DefaultReactSuggestionItem): string {
  return "key" in item && typeof item.key === "string" ? item.key : item.title;
}

const MAC_SYMBOLS: Record<string, string> = { mod: "⌘", cmd: "⌘", ctrl: "⌃", alt: "⌥", shift: "⇧" };

/** "⌘-Alt-1" → "⌘⌥1"; shortcuts without ⌘ (other platforms) keep their spelled-out form. */
function formatShortcut(badge: string): string {
  const parts = badge.split(/[-+]/).filter((part) => part !== "");
  if (!parts.some((part) => part === "⌘" || part.toLowerCase() === "cmd")) return badge;
  return parts.map((part) => MAC_SYMBOLS[part.toLowerCase()] ?? part).join("");
}

function pageItem(host: DatabaseSlashHost | null): DefaultReactSuggestionItem[] {
  const create = host?.createSubPage;
  if (create === undefined) return [];
  const item = {
    key: PAGE,
    title: "Page",
    subtext: "Create a sub-page",
    aliases: ["page", "subpage"],
    icon: createElement(IconPage, { size: 18 }),
    onItemClick: () => void create(),
  };
  return [item];
}

/** "Link to page" sits with the basic blocks (see ORDER); the mentions follow in their own group. */
function linkItems(host: DatabaseSlashHost | null): { link: DefaultReactSuggestionItem[]; mentions: DefaultReactSuggestionItem[] } {
  const open = host?.openMenu?.bind(host);
  if (open === undefined) return { link: [], mentions: [] };
  const row = ({ trigger, ...item }: { title: string; subtext: string; aliases: string[]; icon: ReactElement; trigger: "[[" | "@" }) => ({
    ...item,
    group: INLINE,
    onItemClick: () => open(trigger),
  });
  const icon = (component: typeof IconPage) => createElement(component, { size: 18 });
  const link = row({ title: "Link to page", subtext: "Link to an existing page", aliases: ["link"], icon: icon(IconArrowUpRight), trigger: "[[" });
  const at = createElement("span", { "aria-hidden": true }, "@");
  const keyed = { ...link, key: LINK_TO_PAGE };
  return {
    link: [keyed],
    mentions: [
      row({ title: "Mention a person", subtext: "Notify a teammate", aliases: ["person", "@"], icon: at, trigger: "@" }),
      row({ title: "Mention a page", subtext: "Link a page inline", aliases: ["mention"], icon: icon(IconPage), trigger: "@" }),
    ],
  };
}

const DATABASE_ICONS: Record<string, typeof IconTable> = { inline: IconTable, database: IconDatabase, linked: IconArrowUpRight, table: IconTable, board: IconBoard, list: IconList, calendar: IconCalendar };

function databaseItems(host: DatabaseSlashHost | null): DefaultReactSuggestionItem[] {
  if (host === null) return [];
  return databaseSlashItems.map((item) => ({
    key: `database_${item.trigger}`,
    title: item.title,
    subtext: item.subtext,
    aliases: ["database", item.trigger, `database ${item.trigger}`],
    icon: createElement(DATABASE_ICONS[item.trigger] ?? IconDatabase, { size: 18 }),
    group: "Database",
    onItemClick: () => {
      void item.run(host);
    },
  }));
}

function calloutItem(insert: (() => void) | undefined): DefaultReactSuggestionItem[] {
  if (insert === undefined) return [];
  const item = {
    key: "callout",
    title: "Callout",
    subtext: "Make writing stand out",
    aliases: ["callout", "aside"],
    icon: createElement("span", { "aria-hidden": true }, "💡"),
    onItemClick: insert,
  };
  return [item];
}

/** Notion's "/date": writes today's date at the caret. */
function dateItem(insert: ((text: string) => void) | undefined): DefaultReactSuggestionItem[] {
  if (insert === undefined) return [];
  const item = {
    key: "date",
    title: "Date",
    subtext: "Insert today's date",
    aliases: ["date", "today", "now"],
    icon: createElement(IconCalendar, { size: 18 }),
    group: INLINE,
    onItemClick: () => insert(`${new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })} `),
  };
  return [item];
}

/** Video and audio blocks play uploaded files only, so without uploads they would stay empty */
export function withoutUploads(items: readonly DefaultReactSuggestionItem[]): DefaultReactSuggestionItem[] {
  return items.filter((item) => itemKey(item) !== "video" && itemKey(item) !== "audio");
}

export function buildSlashMenuItems(
  defaults: readonly DefaultReactSuggestionItem[],
  host: DatabaseSlashHost | null,
  insert: { callout?: () => void; text?: (text: string) => void } = {},
): DefaultReactSuggestionItem[] {
  const { link, mentions } = linkItems(host);
  const pool = new Map([...defaults, ...pageItem(host), ...calloutItem(insert.callout), ...link].map((item) => [itemKey(item), item]));
  const ordered: DefaultReactSuggestionItem[] = [];
  for (const { key, group, title, aliases } of ORDER) {
    const item = pool.get(key);
    if (item === undefined) continue;
    pool.delete(key);
    ordered.push({
      ...item,
      group,
      title: title ?? item.title,
      aliases: [...(item.aliases ?? []), ...(aliases ?? [])],
      ...(item.badge === undefined ? {} : { badge: formatShortcut(item.badge) }),
    });
  }
  // A block type BlockNote adds later still shows up, in its own group after the known ones.
  const unknown = [...pool.values()].map((item) => ({ ...item, group: "Other" }));
  return [...ordered, ...mentions, ...dateItem(insert.text), ...unknown, ...databaseItems(host)];
}
