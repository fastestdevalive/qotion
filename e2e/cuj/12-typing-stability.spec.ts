import { expect, test } from "@playwright/test";
import { uniqueEmail } from "../helpers/ids.ts";

interface TypingMetrics {
  layoutShiftSum: number;
  maxShift: number;
  remounts: number;
  titleTops: number[];
  editorTops: number[];
  scrollTops: number[];
}

declare global {
  interface Window {
    __typingMetrics?: {
      shifts: number[];
      remounts: number;
      initialPm: Element | null;
      titleTops: number[];
      editorTops: number[];
      scrollTops: number[];
      sample: () => void;
    };
  }
}

test.describe("CUJ-12 typing stability", () => {
  test("typing ~300 characters in the editor and title causes no flicker, remount, or layout shift", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(uniqueEmail("cuj12"));
    await page.getByLabel("Name").fill("Stability Tester");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/u\/0\/w\/[^/]+$/);

    await page.getByRole("button", { name: "New page", exact: true }).first().click();
    await expect(page).toHaveURL(/\/p\/[^/]+$/);

    const pm = page.locator(".ProseMirror").first();
    await expect(pm).toBeVisible();
    await pm.click();

    await page.evaluate(() => {
      const initialPm = document.querySelector(".ProseMirror");
      const shifts: number[] = [];
      const titleTops: number[] = [];
      const editorTops: number[] = [];
      const scrollTops: number[] = [];
      let remounts = 0;

      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if ("value" in entry && typeof entry.value === "number") {
            shifts.push(entry.value);
          }
        }
      });
      observer.observe({ type: "layout-shift", buffered: false });

      const mo = new MutationObserver(() => {
        const current = document.querySelector(".ProseMirror");
        if (current !== null && current !== window.__typingMetrics?.initialPm) {
          remounts += 1;
        }
      });
      mo.observe(document.body, { childList: true, subtree: true });

      const sample = (): void => {
        const title = document.querySelector(".page-title");
        const editor = document.querySelector(".bn-editor");
        const scroller = document.querySelector(".scroller");
        if (title !== null) titleTops.push(Math.round(title.getBoundingClientRect().top));
        if (editor !== null) editorTops.push(Math.round(editor.getBoundingClientRect().top));
        if (scroller !== null) scrollTops.push(Math.round(scroller.scrollTop));
      };

      window.__typingMetrics = { shifts, remounts, initialPm, titleTops, editorTops, scrollTops, sample };
      sample();
    });

    const bodyText =
      "Typing stability check: this paragraph has about three hundred characters to exercise Yjs persistence, " +
      "Hocuspocus sync, and the offline indicator while typing at human cadence across multiple words and " +
      "sentences without causing the page container or editor to jump up and down.";

    for (let i = 0; i < bodyText.length; i += 1) {
      await page.keyboard.type(bodyText[i] ?? "", { delay: 12 });
      if (i % 40 === 0) {
        await page.evaluate(() => window.__typingMetrics?.sample());
      }
    }
    await page.waitForTimeout(400);
    await page.evaluate(() => window.__typingMetrics?.sample());

    const titleInput = page.getByLabel("Page title");
    await titleInput.click({ force: true });
    const titleText = "Stable Title";
    for (let i = 0; i < titleText.length; i += 1) {
      await page.keyboard.type(titleText[i] ?? "", { delay: 15 });
    }
    await page.waitForTimeout(450);
    await page.evaluate(() => window.__typingMetrics?.sample());

    const metrics: TypingMetrics = await page.evaluate(() => {
      const m = window.__typingMetrics;
      if (m === undefined) throw new Error("missing __typingMetrics");
      const maxShift = m.shifts.reduce((acc, v) => Math.max(acc, v), 0);
      const layoutShiftSum = m.shifts.reduce((acc, v) => acc + v, 0);
      return {
        layoutShiftSum,
        maxShift,
        remounts: m.remounts,
        titleTops: m.titleTops,
        editorTops: m.editorTops,
        scrollTops: m.scrollTops,
      };
    });

    expect(metrics.remounts).toBe(0);
    expect(metrics.maxShift).toBeLessThan(0.005);
    expect(metrics.layoutShiftSum).toBeLessThan(0.01);
    expect(new Set(metrics.titleTops).size).toBe(1);
    expect(new Set(metrics.editorTops).size).toBe(1);
    expect(new Set(metrics.scrollTops).size).toBe(1);
  });
});
