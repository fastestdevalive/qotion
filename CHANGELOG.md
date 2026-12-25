# Changelog

## Unreleased

- An app for Android and iOS (`apps/mobile`), with sign-in through the phone's browser. See the [phone app guide](docs/ops/mobile.md).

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
