import { BlockNoteEditor } from "@blocknote/core";
import { UserId, WorkspaceId } from "@tn/core/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { configureApi } from "../../common/api/index.ts";
import { reportUnreachable, resetConnectivity } from "../../common/offline/connectivity.ts";
import { OfflineError } from "../../common/offline/errors.ts";
import { toastStore } from "../../common/ui/toast.ts";
import { filesOf, insertFiles } from "./pasteFiles.ts";
import { uploadFile } from "../../common/files/upload.ts";

const png = new File(["x"], "shot.png", { type: "image/png" });

function setup(uploadFile: () => Promise<string>, text = "b") {
  const editor = BlockNoteEditor.create({ uploadFile, initialContent: [{ type: "paragraph", content: text }] });
  const blockId = editor.document[0]?.id ?? "";
  return { editor, target: { blockId, placement: "after" as const } };
}
const types = (editor: BlockNoteEditor): string[] => editor.document.map((block) => block.type);
const messages = (): string[] => toastStore.getState().map((toast) => toast.message);

afterEach(() => {
  toastStore.clear();
  resetConnectivity();
  vi.unstubAllGlobals();
});

describe("insertFiles", () => {
  it("inserts an image block and sets its url", async () => {
    const { editor, target } = setup(async () => "/api/v1/files/1");
    await insertFiles(editor, [png], target);
    expect(types(editor)).toEqual(["paragraph", "image", "paragraph"]);
    expect(editor.document[1]?.props).toMatchObject({ url: "/api/v1/files/1", name: "shot.png" });
  });

  it.each([
    ["clip.mp4", "video/mp4", "video"],
    ["clip.mov", "video/quicktime", "video"],
    ["talk.mp3", "audio/mpeg", "audio"],
    ["talk.wav", "audio/x-wav", "audio"],
    ["clip.avi", "video/x-msvideo", "file"],
    ["logo.svg", "image/svg+xml", "file"],
    ["notes.pdf", "application/pdf", "file"],
    ["unnamed", "", "file"],
  ])("%s (%s) becomes a block of type %s", async (name, type, block) => {
    const { editor, target } = setup(async () => "/api/v1/files/1");
    await insertFiles(editor, [new File(["x"], name, { type })], target);
    expect(types(editor)).toEqual(["paragraph", block, "paragraph"]);
    expect(editor.document[1]?.props).toMatchObject({ url: "/api/v1/files/1", name });
  });

  it("inserts nothing and says so when offline", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    const upload = vi.fn(async () => "/api/v1/files/1");
    const { editor, target } = setup(upload);
    await insertFiles(editor, [png], target);
    expect(types(editor)).toEqual(["paragraph"]);
    expect(upload).not.toHaveBeenCalled();
    expect(messages()).toEqual(["You're offline — uploading needs a connection"]);
  });

  it.each([
    ["after text", "b", ["paragraph", "paragraph"]],
    ["on an empty line", "", ["paragraph"]],
  ])("leaves no empty file block when the upload fails %s", async (_name, text, left) => {
    const { editor, target } = setup(() => Promise.reject(new Error("nope")), text);
    await insertFiles(editor, [png], target);
    expect(types(editor)).toEqual(left);
    expect(messages()).toEqual(["Couldn't upload shot.png"]);
  });
});

describe("insertFiles offline mid-upload", () => {
  it("shows the offline message when the connection drops during the upload", async () => {
    const { editor, target } = setup(() => Promise.reject(new OfflineError("OFFLINE_UNSUPPORTED")));
    await insertFiles(editor, [png], target);
    expect(types(editor)).toEqual(["paragraph", "paragraph"]);
    expect(messages()).toEqual(["You're offline — uploading needs a connection"]);
  });
});

describe("insertFiles with the server unreachable", () => {
  it.each([1, 2])("pasting %i file(s) gives exactly one toast", async (count) => {
    for (let i = 0; i < 3; i++) reportUnreachable("http");
    const input = {
      workspaceId: WorkspaceId.parse("01950000-0000-7000-8000-0000000000aa"),
      pageId: "01950000-0000-7000-8000-000000000030",
      account: 0,
      userId: UserId.parse("01950000-0000-7000-8000-00000000000a"),
    };
    const editor = BlockNoteEditor.create({
      uploadFile: (file: File) => uploadFile({ ...input, file }),
      initialContent: [{ type: "paragraph", content: "b" }],
    });
    const target = { blockId: editor.document[0]?.id ?? "", placement: "after" as const };
    // The upload fails before any request; the client only has to exist.
    configureApi({ fetch: vi.fn() });
    await insertFiles(editor, Array.from({ length: count }, () => png), target);
    expect(types(editor)).not.toContain("image");
    expect(messages()).toEqual(["You're offline — uploading needs a connection"]);
  });
});

describe("filesOf", () => {
  it("leaves a paste that also carries text to BlockNote", () => {
    const data = (types: string[]) => ({ types, files: [png] }) as unknown as DataTransfer;
    expect(filesOf(data(["Files"]))).toEqual([png]);
    expect(filesOf(data(["text/html", "Files"]))).toEqual([]);
  });
});

describe("insertFiles in a locked page", () => {
  it("inserts nothing and says why", async () => {
    const editor = BlockNoteEditor.create({ initialContent: [{ type: "paragraph", content: "b" }] });
    await insertFiles(editor, [png], { blockId: editor.document[0]?.id ?? "", placement: "after" });
    expect(types(editor)).toEqual(["paragraph"]);
    expect(messages()).toEqual(["Files can't be added to a locked page"]);
  });
});
