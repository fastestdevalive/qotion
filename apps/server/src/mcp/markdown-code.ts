// Which parts of agent Markdown are code: fenced blocks (also inside blockquotes), indented code blocks and inline
// code spans. Images there are text, so they are never fetched or rewritten. A line-based scan, not a full CommonMark
// parse: where it is unsure (an indented line that may continue a list) it errs towards code, which only leaves an
// image as a link.

type Fence = { char: "`" | "~"; length: number; quoted: boolean };
type State = { fence: Fence | null; indented: boolean; listIndent: number; prevBlank: boolean; lastText: string | null };

const QUOTE = /^(?:[ ]{0,3}>[ ]?)+/;
const FENCE_OPEN = /^\s*(`{3,}|~{3,})(.*)$/;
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

/** Tab stops use the original column, even when a quote prefix has been removed. */
function listContent(body: string, offset: number) {
  const match = LIST_ITEM.exec(body);
  if (match === null) return { content: body, column: 0, indented: false };
  const marker = indentWidth((match[1] ?? "").replace(/\S/g, " "), offset);
  const column = indentWidth(match[2] ?? "", marker);
  const content = body.slice(match[0].length);
  return { content, column: column - offset, indented: column - marker > 4 && content !== "" };
}

function openFence(body: string, quoted: boolean): Fence | null {
  const m = FENCE_OPEN.exec(body);
  const mark = m?.[1];
  if (mark === undefined) return null;
  const char = mark.startsWith("`") ? "`" : "~";
  // A backtick fence's info string has no backticks; else the line is inline code (```a``` ).
  if (char === "`" && (m?.[2] ?? "").includes("`")) return null;
  return { char, length: mark.length, quoted };
}

function closesFence(fence: Fence, body: string): boolean {
  const mark = FENCE_CLOSE.exec(body)?.[1];
  return mark !== undefined && mark.startsWith(fence.char) && mark.length >= fence.length;
}

/** An item ends on dedent. A closing fence can be indented up to three more columns inside it. */
function inFence(line: string, s: State): boolean {
  const fence = s.fence;
  if (fence === null) return false;
  const body = fence.quoted ? line.replace(QUOTE, "") : line;
  if (s.listIndent > 0 && body.trim() !== "") {
    const offset = line.length - body.length;
    const indent = indentWidth(body, offset) - offset - s.listIndent;
    if (indent < 0 || (fence.quoted && line === body)) {
      s.fence = null;
      return false;
    }
    if (indent >= 4) return true;
  }
  if (closesFence(fence, body)) s.fence = null;
  return true;
}

/** An indented line opens a code block only after a blank line that follows ordinary text (not a list or a tag). */
function opensIndentedCode(indent: number, s: State): boolean {
  if (indent < 4 || !s.prevBlank || s.listIndent > 0) return false;
  if (s.lastText === null) return true;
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
  if (s.indented && indent >= 4) return true;
  if (indent < s.listIndent) {
    // The same line can start another block outside this item.
    s.listIndent = 0;
    s.prevBlank = true;
    s.lastText = null;
  }
  s.indented = opensIndentedCode(indent, s);
  return startsCode(body, offset, s);
}

/** A non-blank line outside code: opens a fence or an indented block, or is text. */
function startsCode(body: string, offset: number, s: State): boolean {
  const item = listContent(body, offset);
  s.indented ||= item.indented;
  s.fence = s.indented ? null : openFence(item.content, offset > 0);
  if (!s.indented && item.column > 0) s.listIndent = item.column;
  s.prevBlank = false;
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
  const s: State = { fence: null, indented: false, listIndent: 0, prevBlank: true, lastText: null };
  return md
    .split("\n")
    .map((line) => (isCodeLine(line, s) ? line : outsideCodeSpans(line, fn)))
    .join("\n");
}
