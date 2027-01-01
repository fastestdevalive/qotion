import { PageId } from "@tn/core/contracts";
import { describe, expect, it, vi } from "vitest";
import type { ServiceCtx } from "../db/ctx.ts";
import { AppError } from "../errors.ts";
import { imageBudget, importRemoteImages, MAX_IMAGES_PER_CALL, writeAgentMarkdown } from "./agent-images.ts";
import { findRemoteImages } from "./markdown-images.ts";
import type { McpServices } from "./ports.ts";
import type { ToolEnv } from "./tool.ts";

const PAGE = PageId.parse("0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b");
const FILE = "/api/v1/files/0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c";
const ctx = {} as ServiceCtx;

function envWith(services: Partial<McpServices>): ToolEnv {
  return { services, appUrl: "https://notes.example" } as unknown as ToolEnv;
}

describe("findRemoteImages", () => {
  it("finds https images in Markdown, Notion tags and <img>, once each, outside code fences", () => {
    const md = [
      "![a](https://h.example/1.png) and ![b](<https://h.example/2.png> \"t\")",
      '<image source="https://h.example/3.png">Cap</image>',
      '<img alt="x" src="https://h.example/4.png">',
      "![dup](https://h.example/1.png) ![own](/api/v1/files/abc) ![plain](http://h.example/5.png)",
      "```",
      "![code](https://h.example/6.png)",
      "```",
    ].join("\n");
    expect(findRemoteImages(md)).toEqual(["https://h.example/1.png", "https://h.example/2.png", "https://h.example/3.png", "https://h.example/4.png"]);
  });

  it.each([
    ["an inline code span", "Use `![x](https://h.example/c.png)` or ``![y](https://h.example/c.png)`` here"],
    ["an indented code block", "Example:\n\n    ![x](https://h.example/c.png)\n\tmore ![y](https://h.example/c.png)"],
    ["a literal list fence in indented code", "    - ```md\n    ![x](https://h.example/c.png)"],
    ["a fence inside a blockquote", "> ```\n> ![x](https://h.example/c.png)\n> ```"],
    ["a fence starting a list item", "- ```md\n  ![x](https://h.example/c.png)\n  ```"],
    ["a list fence with Windows line endings", "- ```md\r\n  ![x](https://h.example/c.png)\r\n  ```\r"],
    ["a list nested on the same line", "- 10. ~~~md\n      ![x](https://h.example/c.png)\n      ~~~"],
    ["a quotation inside a list item", "- > ~~~md\n  > ![x](https://h.example/c.png)\n  > ~~~"],
    ["nested items at a quoted tab stop", "> > - -\t~~~md\n> >     ![x](https://h.example/c.png)\n> >     ~~~"],
    ["a quoted ordered list's fence", "> 1. ~~~md\n>    ![x](https://h.example/c.png)\n>    ~~~"],
    ["a deeply indented fence inside an item", "- ~~~md\n      ~~~\n  ![x](https://h.example/c.png)\n  ~~~"],
    ["an item with a tab after the marker", "-\t~~~md\n\t\t~~~\n\t![x](https://h.example/c.png)\n\t~~~"],
    ["a quoted item with a tab stop", "> -\t~~~md\n>       ~~~\n>   ![x](https://h.example/c.png)\n>   ~~~"],
    ["a fence ending with the list", "10. ~~~md\n    ![x](https://h.example/c.png)"],
    ["an indented example after a marker", "-     ~~~md\n      ![x](https://h.example/c.png)"],
    ["a four-backtick fence holding three", "````md\n```\n![x](https://h.example/c.png)\n```\n![y](https://h.example/c.png)\n````"],
    ["a backtick fence holding a tilde one", "```\n~~~\n![x](https://h.example/c.png)\n~~~\n![y](https://h.example/c.png)\n```"],
  ])("skips images in %s", (_label, md) => {
    expect(findRemoteImages(`${md}\n\n![after](https://h.example/after.png)`)).toEqual(["https://h.example/after.png"]);
  });

  it("resumes imports at the next list item even without a closing fence", () => {
    const md = "- ```md\n  ![code](https://h.example/code.png)\n- ![next](https://h.example/next.png)";
    expect(findRemoteImages(md)).toEqual(["https://h.example/next.png"]);
  });

  it("uses the inner content column when a nested list ends at a sibling", () => {
    const md = "1. - ~~~md\n     ![code](https://h.example/code.png)\n   - ![next](https://h.example/next.png)";
    expect(findRemoteImages(md)).toEqual(["https://h.example/next.png"]);
  });

  it.each([
    ["a sibling item", "- a\n\t- b\n\t- "],
    ["parent text after a nested item", "- a\n\t- b\n\tmore "],
    ["parent text after two levels", "- a\n\t- b\n\t\t- c\n\n    "],
    ["a sibling after two markers on one line", "10. - b\n    - "],
  ])("imports images in %s", (_label, prefix) => {
    expect(findRemoteImages(`${prefix}![](https://h.example/image.png)`)).toEqual(["https://h.example/image.png"]);
  });

  it("still skips indented code after returning to a parent list item", () => {
    const md = "- a\n\t- b\n\tmore\n\n      ![](https://h.example/code.png)\n    ![](https://h.example/real.png)";
    expect(findRemoteImages(md)).toEqual(["https://h.example/real.png"]);
  });

  it.each(["10. example\n\n        ~~~md", "10.     ~~~md"])("ends indented code at the item's content column after %j", (start) => {
    const md = `${start}\n        ![code](https://h.example/code.png)\n\n    ![next](https://h.example/next.png)`;
    expect(findRemoteImages(md)).toEqual(["https://h.example/next.png"]);
  });

  it("accepts up to three extra spaces before a list item's closing fence", () => {
    const md = "10. ~~~md\n    ![code](https://h.example/code.png)\n       ~~~\n    ![next](https://h.example/next.png)";
    expect(findRemoteImages(md)).toEqual(["https://h.example/next.png"]);
  });

  it("still finds images in list items, their continuations and Notion's tab-indented children", () => {
    const md = [
      "- item ![a](https://h.example/a.png)",
      "",
      "    ![b](https://h.example/b.png)",
      "<callout>",
      "\t![c](https://h.example/c.png)",
      "",
      "\t![d](https://h.example/d.png)",
      "</callout>",
      "Text with a `code` span and ![e](https://h.example/e.png) \\`not code ![f](https://h.example/f.png)",
    ].join("\n");
    expect(findRemoteImages(md)).toEqual(["a", "b", "c", "d", "e", "f"].map((n) => `https://h.example/${n}.png`));
  });

  it("captures URLs with balanced parentheses whole", () => {
    const md = '![w](https://en.wikipedia.org/wiki/File:Foo_(bar).png) ![t](https://h.example/a_(1).png "Title")';
    expect(findRemoteImages(md)).toEqual(["https://en.wikipedia.org/wiki/File:Foo_(bar).png", "https://h.example/a_(1).png"]);
  });

  it("decodes HTML entities in <img src> and <image source>", () => {
    const md = '<img src="https://h.example/a.png?x=1&amp;y=2&#38;z=&#x33;">\n<image source=\'https://h.example/b.png?q=&quot;&#39;&lt;&gt;\'>Cap</image>';
    expect(findRemoteImages(md)).toEqual(["https://h.example/a.png?x=1&y=2&z=3", `https://h.example/b.png?q="'<>`]);
  });
});

describe("importRemoteImages", () => {
  it.each(["\n", "\r\n"])("preserves a list item's fenced example and imports the following attachment with %j endings", async (eol) => {
    const storeRemoteFile = vi.fn(async () => FILE);
    const example = ["1. ```md", '   <file source="https://h.example/example.txt"/>', "   ```", "", ""].join(eol);
    const markdown = `${example}<file source="https://h.example/real.txt">Notes</file>`;
    const out = await importRemoteImages(envWith({ storeRemoteFile }), ctx, { pageId: PAGE, markdown, budget: imageBudget() });
    expect(storeRemoteFile).toHaveBeenCalledExactlyOnceWith(ctx, PAGE, "https://h.example/real.txt", "Notes");
    expect(out.markdown).toBe(`${example}<file source="${FILE}">Notes</file>`);
  });

  it("points stored images at their files and keeps the rest as they were, with a warning", async () => {
    const storeRemoteImage = vi.fn(async (_ctx: ServiceCtx, _id: PageId, url: string) => {
      if (url.includes("bad")) throw new AppError("FILE_TYPE_MISMATCH", "the URL is not an image");
      if (url.includes("private")) throw new AppError("VALIDATION_FAILED", "the image could not be downloaded");
      return FILE;
    });
    const md = '![A](https://h.example/ok.png?sig=1)\n<img alt="[2]" src="https://h.example/ok.png?sig=1">\n<image source="https://h.example/ok.png?sig=1">Chart</image>\n![B](https://h.example/bad.html)\n<img src="https://private.example/x.png">';
    const out = await importRemoteImages(envWith({ storeRemoteImage }), ctx, { pageId: PAGE, markdown: md, budget: imageBudget() });
    expect(out.markdown).toBe(`![A](${FILE})\n![\\[2\\]](${FILE})\n<image source="${FILE}">Chart</image>\n![B](https://h.example/bad.html)\n<img src="https://private.example/x.png">`);
    expect(out.warnings).toEqual([
      "image h.example/bad.html not imported (the URL is not an image); kept as a link",
      "image private.example/x.png not imported (the image could not be downloaded); kept as a link",
    ]);
    expect(storeRemoteImage).toHaveBeenCalledTimes(3);
  });

  it("keeps the caption of an imported video or audio file, its characters still encoded", async () => {
    const storeRemoteFile = vi.fn(async () => FILE);
    const md =
      '<video source="https://h.example/a.mp4" caption="Take 2 &amp; &quot;final&quot; &lt;cut&gt;">a.mp4</video>\n' +
      "<audio caption='It&#39;s on' source=\"https://h.example/b.mp3\"/>\n" +
      '<file source="https://h.example/c.zip" caption="none">c.zip</file>\n<video source="https://h.example/a.mp4" caption="Again">a.mp4</video>';
    const out = await importRemoteImages(envWith({ storeRemoteFile }), ctx, { pageId: PAGE, markdown: md, budget: imageBudget() });
    expect(out.markdown).toBe(
      `<video source="${FILE}" caption="Take 2 &#38; &#34;final&#34; &#60;cut&#62;">a.mp4</video>\n` +
        `<audio source="${FILE}" caption="It's on"></audio>\n` +
        `<file source="${FILE}">c.zip</file>\n<video source="${FILE}" caption="Again">a.mp4</video>`,
    );
    expect(storeRemoteFile).toHaveBeenCalledTimes(3);
  });

  it(`downloads at most ${MAX_IMAGES_PER_CALL} images per call, sharing the budget across writes`, async () => {
    const storeRemoteImage = vi.fn(async () => FILE);
    const env = envWith({ storeRemoteImage });
    const budget = imageBudget();
    const md = (from: number, count: number) => Array.from({ length: count }, (_, i) => `![](https://h.example/${from + i}.png)`).join("\n");
    const first = await importRemoteImages(env, ctx, { pageId: PAGE, markdown: md(0, 15), budget });
    const second = await importRemoteImages(env, ctx, { pageId: PAGE, markdown: md(15, 10), budget });
    expect(first.warnings).toEqual([]);
    expect(second.warnings).toHaveLength(5);
    expect(second.warnings[0]).toBe(`image h.example/20.png not imported (more than ${MAX_IMAGES_PER_CALL} images in one call); kept as a link`);
    expect(storeRemoteImage).toHaveBeenCalledTimes(MAX_IMAGES_PER_CALL);
  });

  it("aborts on no access to the page instead of warning", async () => {
    const storeRemoteImage = vi.fn(async () => {
      throw new AppError("FORBIDDEN");
    });
    const run = importRemoteImages(envWith({ storeRemoteImage }), ctx, { pageId: PAGE, markdown: "![](https://h.example/a.png)", budget: imageBudget() });
    await expect(run).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("starts no new download once one rejects the batch", async () => {
    const storeRemoteImage = vi.fn(async (_ctx: ServiceCtx, _id: PageId, url: string) => {
      await new Promise((resolve) => setImmediate(resolve));
      if (url.endsWith("/0.png")) throw new AppError("FORBIDDEN");
      return FILE;
    });
    const md = Array.from({ length: 12 }, (_, i) => `![](https://h.example/${i}.png)`).join("\n");
    const run = importRemoteImages(envWith({ storeRemoteImage }), ctx, { pageId: PAGE, markdown: md, budget: imageBudget() });
    await expect(run).rejects.toMatchObject({ code: "FORBIDDEN" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(storeRemoteImage).toHaveBeenCalledTimes(4);
  });

  it("throws a server fault (not an AppError) instead of turning it into a warning", async () => {
    const storeRemoteImage = vi.fn(async () => {
      throw new Error("blob store unreachable");
    });
    const run = importRemoteImages(envWith({ storeRemoteImage }), ctx, { pageId: PAGE, markdown: "![](https://h.example/a.png)", budget: imageBudget() });
    await expect(run).rejects.toThrow("blob store unreachable");
  });

  it("falls back to links when the server cannot download images", async () => {
    const writeMarkdown = vi.fn(async () => undefined);
    const warnings = await writeAgentMarkdown(envWith({ writeMarkdown }), ctx, { pageId: PAGE, markdown: "![x](https://h.example/a.png)", mode: "replace", budget: imageBudget() });
    expect(writeMarkdown).toHaveBeenCalledWith(ctx, PAGE, "[x](https://h.example/a.png)", { mode: "replace" });
    expect(warnings).toEqual(["image h.example/a.png not imported (this server does not download images); kept as a link"]);
  });

  it("runs at most four downloads at once", async () => {
    let active = 0;
    let peak = 0;
    const storeRemoteImage = vi.fn(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setImmediate(resolve));
      active -= 1;
      return FILE;
    });
    const md = Array.from({ length: 10 }, (_, i) => `![](https://h.example/${i}.png)`).join("\n");
    await importRemoteImages(envWith({ storeRemoteImage }), ctx, { pageId: PAGE, markdown: md, budget: imageBudget() });
    expect(peak).toBe(4);
  });
});
