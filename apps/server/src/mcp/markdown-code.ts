// Which parts of agent Markdown are code: fenced blocks (also inside blockquotes), indented code blocks and inline
// code spans. Images there are text, so they are never fetched or rewritten. A line-based scan, not a full CommonMark
// parse: where it is unsure (an indented line that may continue a list) it errs towards code, which only leaves an
// image as a link.

type Fence = { char: "`" | "~"; length: number; quotes: number[] };
type State = { fence: Fence | null; indented: boolean; listIndents: number[]; prevBlank: boolean; lastText: string | null };

const listIndent = (s: State): number => s.listIndents.at(-1) ?? 0;

const QUOTE = /^(?:[ ]{0,3}>[ ]?)+/;
// Lines are split on LF. A trailing CR belongs to the original Markdown and must survive rewrites.
const FENCE_OPEN = /^\s*(`{3,}|~{3,})(.*)$/s;
const FENCE_CLOSE = /^\s*(`{3,}|~{3,})\s*$/;
const LIST_ITEM = /^([ \t]*(?:[-*+]|\d{1,9}[.)]))([ \t]+|$)/;

const indentWidth = (line: string, start = 0): number => {
  let width = start;
  for (const ch of line) {
    if (ch === " ") width += 1;
    else if (ch === "\t") width += 4 - (width % 4);
    else break;
  }
  return width;
};

/** Consume nested markers on the same line. Each quote starts a new indentation
 * context, but tab stops still use the column in the original line. */
function blockContent(line: string, listIndents: number[]) {
  let content = line;
  let column = 0;
  let base = 0;
  let indented = false;
  const quotes: number[] = [];
  while (content !== "") {
    const quote = /^[ ]{0,3}>[ ]?/.exec(content);
    if (quote !== null) {
      // A quote inside a list starts its own content columns.
      if (column > base) listIndents.length = 0;
      quotes.push(column - base);
      column += quote[0].length;
      base = column;
      content = content.slice(quote[0].length);
      continue;
    }
    const match = LIST_ITEM.exec(content);
    if (match === null) break;
    const marker = indentWidth((match[1] ?? "").replace(/\S/g, " "), column);
    column = indentWidth(match[2] ?? "", marker);
    content = content.slice(match[0].length);
    // With five or more spaces, only the first is list padding. The rest starts indented code.
    if (column - marker > 4 && content !== "") {
      column = marker + 1;
      indented = true;
    }
    listIndents.push(column - base);
    if (indented) break;
  }
  return { content, indented, quotes };
}

function openFence(body: string, quotes: number[]): Fence | null {
  const m = FENCE_OPEN.exec(body);
  const mark = m?.[1];
  if (mark === undefined) return null;
  const char = mark.startsWith("`") ? "`" : "~";
  // A backtick fence's info string has no backticks; else the line is inline code (```a``` ).
  if (char === "`" && (m?.[2] ?? "").includes("`")) return null;
  return { char, length: mark.length, quotes };
}

function closesFence(fence: Fence, body: string): boolean {
  const mark = FENCE_CLOSE.exec(body)?.[1];
  return mark !== undefined && mark.startsWith(fence.char) && mark.length >= fence.length;
}

/** A quote must continue at the same list depth, so "- >" and "> -" have different continuations. */
function fenceBody(line: string, quotes: number[]) {
  let body = line;
  let offset = 0;
  for (const column of quotes) {
    const mark = /^[ \t]*>[ ]?/.exec(body);
    const indent = indentWidth(body, offset) - offset - column;
    if (mark === null || indent < 0 || indent > 3) return null;
    offset += column + indent + (mark[0].endsWith(" ") ? 2 : 1);
    body = body.slice(mark[0].length);
  }
  return { body, offset };
}

/** An item ends on dedent. A closing fence can be indented up to three more columns inside it. */
function inFence(line: string, s: State): boolean {
  const fence = s.fence;
  if (fence === null) return false;
  const rest = fenceBody(line, fence.quotes);
  if (rest === null) {
    s.fence = null;
    return false;
  }
  const { body, offset } = rest;
  if (body.trim() === "") return true;
  const indent = indentWidth(body, offset) - offset - listIndent(s);
  if (indent < 0) {
    s.fence = null;
    return false;
  }
  if (indent < 4 && closesFence(fence, body)) s.fence = null;
  return true;
}

/** Indented code needs four extra columns after the list padding. Keep Notion's tag children as text. */
function opensIndentedCode(indent: number, s: State): boolean {
  if (indent < listIndent(s) + 4 || !s.prevBlank) return false;
  if (listIndent(s) > 0 || s.lastText === null) return true;
  return indentWidth(s.lastText) < 4 && !s.lastText.trimStart().startsWith("<");
}

/** True when `line` is code; advances `s`. */
function isCodeLine(line: string, s: State): boolean {
  if (inFence(line, s)) return true;
  const body = line.replace(QUOTE, "");
  if (body.trim() === "") {
    s.prevBlank = true;
    return s.indented;
  }
  const offset = line.length - body.length;
  const indent = indentWidth(body, offset) - offset;
  if (s.indented && indent >= listIndent(s) + 4) return true;
  if (indent < listIndent(s)) {
    // A sibling or continuation may still be inside a parent item.
    while (indent < listIndent(s)) s.listIndents.pop();
    s.prevBlank = true;
    s.lastText = null;
  }
  s.indented = opensIndentedCode(indent, s);
  s.prevBlank = false;
  return s.indented || startsCode(line, body, s);
}

/** A non-blank line outside code: opens a fence or an indented block, or is text. */
function startsCode(line: string, body: string, s: State): boolean {
  const item = blockContent(line, s.listIndents);
  s.indented = item.indented;
  s.fence = item.indented ? null : openFence(item.content, item.quotes);
  const code = s.fence !== null || s.indented;
  if (!code) s.lastText = body;
  return code;
}

/** Applies `fn` to the text of `line` outside inline code spans (`` `x` ``, ``` ``x`` ```); backslash escapes count. */
function outsideCodeSpans(line: string, fn: (text: string) => string): string {
  let out = "";
  let from = 0;
  let i = 0;
  while (i < line.length) {
    if (line[i] === "\\") {
      i += 2;
      continue;
    }
    if (line[i] !== "`") {
      i += 1;
      continue;
    }
    const run = /^`+/.exec(line.slice(i))?.[0] ?? "`";
    const close = new RegExp(`(?<!\`)${run}(?!\`)`, "g");
    close.lastIndex = i + run.length;
    const end = close.exec(line);
    if (end === null) {
      i += run.length;
      continue;
    }
    out += fn(line.slice(from, i)) + line.slice(i, end.index + run.length);
    i = end.index + run.length;
    from = i;
  }
  return out + fn(line.slice(from));
}

/** Applies `fn` to every piece of `md` that is not code; code is kept byte for byte. */
export function mapOutsideCode(md: string, fn: (text: string) => string): string {
  const s: State = { fence: null, indented: false, listIndents: [], prevBlank: true, lastText: null };
  return md
    .split("\n")
    .map((line) => (isCodeLine(line, s) ? line : outsideCodeSpans(line, fn)))
    .join("\n");
}
