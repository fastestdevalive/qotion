# 0016: Pages locked with a password, encrypted in the browser

- **Status:** Proposed
- **Date:** 2026-12-28
- **Deciders:** maintainers
- **Supersedes:** none
- **Affects contracts:** DB schema (`page_locks`, `pages.locked`), JSONB `page-lock` v1, REST, /ws, MCP

## Context

Issue #8 asks for encryption. The server needs readable text for search, live editing, comments, mentions and MCP, so
it cannot be encrypted for every page without giving those up. A few pages (a diary, notes about health or money) are
worth that price. For them the server must not be able to read the body at all.

## Decision

- **A lock belongs to one page.** Its body is encrypted in the browser. The server stores the ciphertext and never
  gets the password, the data key or the text. Title, icon, cover and the place in the tree stay readable. Subpages are
  separate pages and are not locked with it.
- **Crypto is WebCrypto only.** Each lock has a random 256 bit data key. PBKDF2-SHA-256 with 600,000 iterations and a
  random salt makes a key from the password, and that key wraps the data key. HKDF makes one AES-256-GCM key per part from
  the data key. Every save has a new random 96 bit nonce. The authenticated data names the version, page, lock and part,
  so a ciphertext moved to another page, lock or part does not open. For the body it also names the document schema
  version, which is stored next to it in the open. Two constants hold the count for new locks and the lowest count
  accepted. Accepting a lower one than new locks use opens no downgrade: the browser never takes a count for a new key
  from the server, and a stored key with a changed count does not open.
- **`page_locks` replaces `page_docs`.** While a page is locked it has no `page_docs` row. The collab store, derive and
  every other writer need that row, so none of them can bring text back, whatever a client still sends. On top of that
  they check `pages.locked` and answer `PAGE_LOCKED`.
- **Locking is one transaction.** The browser reads the current body with a hash of it, encrypts, and sends the hash back.
  If the stored body changed meanwhile, the server answers `STALE_VERSION` and the browser starts again. Else the
  transaction stores the ciphertext and deletes `page_docs`, `blocks`, body mentions, threads left without comments (they
  quote the text) and stored job errors of the page. Open `/collab` connections are read-only during it and closed after
  it.
- **Saves carry the revision they were made from.** A stale one gets `STALE_VERSION`; the browser then decrypts the newer
  state, merges with Yjs and retries. `keyId` is new for every lock, so a tab that holds the key of an earlier lock cannot
  overwrite a new one. Like collab saves, body saves are exempt from `withWrite`.
- **Every write proves that the lock was opened.** The browser makes a 256 bit write secret from the data key, with an
  HKDF info of its own, so it says nothing about the keys of the parts. It sends it when it locks and with every save,
  password change and removal. The server stores only its SHA-256, compares in constant time and answers `WRONG_LOCK_KEY`.
  Without the password nobody can replace the text, change the password or remove the lock, whatever rights they have on
  the page. The secret is in no answer, log line, activity row or job. It belongs to the data key, so it stays the same
  when the password changes, and tabs that are open then keep saving. A new lock has a new one.
- **The key lives in the memory of one tab**, as a key object the browser does not export. It is dropped by "Lock now",
  after 15 minutes without activity, on sign-out and on reload. Edits that cannot be saved at that moment stay in memory,
  encrypted. A later password of the same lock opens them too. If the page was locked anew since, they need the earlier
  password: the app says so, and offers to discard them. The IndexedDB copy of a page is deleted once the browser learns
  of the lock. A copy with unsent edits stays until the page is unlocked there, is merged then, and is deleted.
- **Removing the lock writes the same Yjs history back**, so offline copies from before the lock still merge.
- **Locking takes the right to delete the page forever** (`page.delete_forever`). Editors of a shared page can only move it
  to Trash, which can be undone. A lock with a password nobody else knows cannot, so it asks for the same right. In the own
  Private section everyone has it.
- **Agents never lock, save or unlock.** MCP `fetch` says that the page is locked.
- **Exports name a locked page and leave its content out.** Its Markdown file says so, and its subpages are exported.

Refused in this version: databases, rows and row templates, and pages with comments, uploaded files or databases in the
body. The transaction that locks checks this, and the dialog says it before it asks for a password. A locked page has no
text search, live cursors, comments, mentions, offline use, duplicate or block moves.

Uploaded files would be readable on the server, so a locked page takes none: the server refuses an upload to it, also one
that began before the lock, and the editor offers none. Covers stay as they were. Files that were taken off the page
before the lock lose their name with it and are deleted by the next `file-gc`.

## What it protects against

Protected: the body of a locked page against someone who gets a copy of the database, the disk or a backup made after the
lock, and against an administrator who only looks at stored data.

Not protected:

- **A server that is made to attack.** It serves the JavaScript that sees the password. It can also answer with an
  older revision of the ciphertext, which the browser cannot tell from the current one.
- **What was there before.** Backups, WAL and replicas from before the lock hold the text. Postgres frees deleted rows
  on `VACUUM` and does not overwrite them at once, so the text can stay in the data files for a while.
- **Weak passwords.** Whoever has the ciphertext, and everyone who may open the page gets it, can try passwords offline. A
  new password needs at least 12 characters.
- **People who knew the password.** Changing the password wraps the same data key again. Who only remembers the old password
  is shut out. Who kept a copy of the old wrapped key (a backup, an answer of the server) can still get the data key with the
  old password, and with it read the page and write to it as long as they have access to it. Removing the lock and locking
  again makes a new data key and ends that.
- **Deleting the whole page.** Trash, and deleting forever for those who have the right, need no password.
- **What stays readable:** the title, sizes, times, who edited, and who was mentioned before the lock.
- **People who may delete the page.** Who may delete it forever may also lock it, and a forgotten password cannot be reset.

## Consequences

- Browsers offer WebCrypto on https and localhost only. Over plain http the app says so and offers no lock.
- A document schema change cannot be migrated by the server while a page is locked. `page_locks.schema_version` says
  what is inside. An older editor refuses to open a newer body. `DOC_EDIT_VERSIONS` lists the versions whose step edits
  documents, and a test ties it to the server's steps. The browser does not open, save, lock or unlock a body that misses
  such a step, so no body is stamped with a version it was not upgraded to. No page can need that today: the only such step
  is older than locks. The next one has to come with a way to run it in the browser.
- Every save uploads the whole encrypted state, at most 8 MB.
- Failed jobs no longer store the values of a failed query, which could hold page text.
- Enforced by `test/integration/page-locks`: it writes a marker into a page, locks it, and looks for the marker in every
  column of every table of `public` and `pgboss`, as text, bytes and base64.

## Alternatives considered

- **Encrypting the database or the disk:** good against a stolen disk, already possible below the app, and no help
  against a copied dump or a curious administrator. Independent of this.
- **End-to-end encryption of a whole workspace:** loses search, databases, notifications and MCP everywhere, and needs
  key sharing between members.
- **Live collaboration over encrypted Yjs updates:** the server could no longer compact the history, and presence would
  leak editing patterns. Merging whole states is enough for a page few people open.
- **Argon2id for the password:** stronger against GPUs, but not in WebCrypto, so it needs a WebAssembly dependency. The
  envelope names its KDF, so it can be added later.
