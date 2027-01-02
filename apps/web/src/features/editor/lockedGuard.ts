import { createExtension } from "@blocknote/core";
import { Plugin, type Transaction } from "prosemirror-state";
import { toastStore } from "../../common/ui/toast.ts";

const REFUSED = "Databases and uploaded files can't be added to a locked page";
const OWN_FILE = /^\/api\/v1\/files\//;

/** Of a pasted or dropped block the server learns nothing: it would take the database or file for deleted */
export function holdsServerContent(doc: Transaction["doc"]): boolean {
  let found = false;
  doc.descendants((node) => {
    const url: unknown = node.attrs["url"];
    found ||= node.type.name === "databaseView" || (typeof url === "string" && OWN_FILE.test(url));
    return !found;
  });
  return found;
}

export const lockedGuard = createExtension(() => ({
  key: "lockedGuard",
  prosemirrorPlugins: [
    new Plugin({
      filterTransaction(tr, state) {
        // What is there already, from an edit made before the lock, must not stop every other edit
        if (!tr.docChanged || !holdsServerContent(tr.doc) || holdsServerContent(state.doc)) return true;
        toastStore.show({ message: REFUSED });
        return false;
      },
    }),
  ],
}));
