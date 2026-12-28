# Changelog

## 0.0.2

A patch release with fixes for crashes and for the Notion importer.

**Manual step: imports that stopped on 0.0.1**

Skip this unless a Notion import stopped partway on 0.0.1. Such an import left no mark of what was unfinished: re-run it once with `--refresh-bodies`, which also replaces text edited in Qotion. Back up first and use the same `--as` user, as the [import guide](https://github.com/fastestdevalive/qotion/blob/v0.0.2/docs/ops/import.md) describes.

**Fixes**

- The server keeps running when the database connection drops, for example when Postgres restarts
- A stopped Notion import now finishes its empty rows when you run it again
- Text, covers, files and icons added in Qotion while an import fills a page, or before a stopped import is run again, are kept
- The import guide takes a database backup first
- The restore steps now clear the browsers' copies before the app starts, so old content does not sync back

**Upgrade**

Follow [Upgrade](https://github.com/fastestdevalive/qotion/blob/v0.0.2/docs/ops/install.md#upgrade) in the install guide.

**Thanks**

[Ruslan Hasanov](https://github.com/Ruslanbek0809) contributed the importer fixes and the backup and restore steps.

## 0.0.1

The first release of Qotion, a self-hosted, Notion-style workspace for teams. It is an early version: back up before you upgrade, and expect rough edges.

**What is in it**

- Pages with live co-editing, comments, mentions and offline editing
- Databases with table, board, calendar and list views, relations, rollups and formulas
- Five built-in templates, and a guide for importing a page from Notion with your own AI app
- An MCP server, so Claude, Cursor and other agents can work in the workspaces you choose
- Teamspaces, private pages, search, notifications by push and email

**Install**

You need Docker and a Google OAuth client. Follow the [install guide](https://github.com/fastestdevalive/qotion/blob/v0.0.1/docs/ops/install.md).

**Files**

- `compose.yaml` runs Qotion and Postgres. The image is `ghcr.io/fastestdevalive/qotion:0.0.1`, for Intel/AMD and ARM.
- `qotion.mcpb` is the Claude Desktop extension. It works with any Qotion server, and every server also offers it under Settings → Connections.
- `SHA256SUMS` has the checksums of both.
