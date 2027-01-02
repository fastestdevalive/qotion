import { expect, it, vi } from "vitest";
import { changePassword, createLock, openLock } from "./crypto.ts";

// As after a release that made new locks slower to guess
const RAISED = 700_000;
const now = vi.hoisted(() => ({ iterations: 600_000 }));
vi.mock("@tn/core/contracts", async (original) => {
  const contracts = await original<typeof import("@tn/core/contracts")>();
  return Object.defineProperty({ ...contracts }, "PAGE_LOCK_ITERATIONS", { get: () => now.iterations });
});

it("opens older locks after the count for new ones was raised, and raises theirs with the next password", async () => {
  const pageId = "01950000-0000-7000-8000-000000000030";
  const body = { state: new Uint8Array([0, 0]), schemaVersion: 6 };
  const { envelope } = await createLock({ pageId, password: "correct horse", body });
  now.iterations = RAISED;
  expect((await createLock({ pageId, password: "correct horse", body })).envelope.key.kdf.iterations).toBe(RAISED);
  await openLock({ pageId, password: "correct horse", key: envelope.key });
  const key = await changePassword({ pageId, password: "correct horse", newPassword: "staple the battery", key: envelope.key });
  expect([envelope.key.kdf.iterations, key.kdf.iterations]).toEqual([600_000, RAISED]);
});
