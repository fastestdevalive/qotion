// Which parts of agent Markdown are code: fenced blocks (also inside blockquotes), indented code blocks and inline
// code spans. Images there are text, so they are never fetched or rewritten. A line-based scan, not a full CommonMark
// parse: where it is unsure (an indented line that may continue a list) it errs towards code, which only leaves an
// image as a link.

type Fence = { char: "`" | "~"; length: number };
type State = { fence: Fence | null; indented: boolean; inList: boolean; prevBlank: boolean; lastText: string | null };

const QUOTE = /^(?:[ ]{0,3}>[ ]?)+/;
const FENCE_OPEN = /^\s*(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^\s*(`{3,}|~{3,})\s*$/;
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;

const indentWidth = (line: string): number => {
  let width = 0;
  for (const ch of line) {
    if (ch === " ") width += 1;
    else if (ch === "\t") width += 4 - (width % 4);
    else break;
  }
  return width;
};

function openFence(body: string): Fence | null {
  const m = FENCE_OPEN.exec(body);
  const mark = m?.[1];
  if (mark === undefined) return null;
  const char = mark.startsWith("`") ? "`" : "~";
  // A backtick fence's info string has no backticks; else the line is inline code (```a``` ).
  if (char === "`" && (m?.[2] ?? "").includes("`")) return null;
  return { char, length: mark.length };
}

function closesFence(fence: Fence, body: string): boolean {
  const mark = FENCE_CLOSE.exec(body)?.[1];
  return mark !== undefined && mark.startsWith(fence.char) && mark.length >= fence.length;
}

/** An indented line opens a code block only after a blank line that follows ordinary text (not a list or a tag). */
function opensIndentedCode(line: string, s: State): boolean {
  if (indentWidth(line) < 4 || !s.prevBlank || s.inList) return false;
  if (s.lastText === null) return true;
  return indentWidth(s.lastText) < 4 && !s.lastText.trimStart().startsWith("<");
}

/** True when `line` is code; advances `s`. */
function isCodeLine(line: string, s: State): boolean {
  const body = line.replace(QUOTE, "");
  if (s.fence !== null) {
    if (closesFence(s.fence, body)) s.fence = null;
    return true;
  }
  const blank = line.trim() === "";
  if (s.indented && (blank || indentWidth(line) >= 4)) return true;
  s.indented = false;
  if (blank) {
    s.prevBlank = true;
    return false;
  }
  return startsCode(line, body, s);
}

/** A non-blank line outside code: opens a fence or an indented block, or is text. */
function startsCode(line: string, body: string, s: State): boolean {
  // A fence can start on the list marker's line. Its closing line has only indentation.
  const content = body.replace(LIST_ITEM, "");
  s.indented = opensIndentedCode(line, s);
  s.fence = s.indented ? null : openFence(content);
  if (!s.indented && content !== body) s.inList = true;
  else if (indentWidth(line) === 0) s.inList = false;
  s.prevBlank = false;
  const code = s.fence !== null || s.indented;
  if (!code) s.lastText = line;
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
  const s: State = { fence: null, indented: false, inList: false, prevBlank: true, lastText: null };
  return md
    .split("\n")
    .map((line) => (isCodeLine(line, s) ? line : outsideCodeSpans(line, fn)))
    .join("\n");
}
