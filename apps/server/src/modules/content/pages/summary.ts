import { UserId, type PageSummary, type TrashItem } from "@tn/core/contracts";
import type { PageRow, TrashRow } from "./repo.ts";

export function toSummary(row: PageRow): PageSummary {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    teamId: row.teamId,
    parentType: row.parentType,
    parentPageId: row.parentPageId,
    collectionId: row.collectionId,
    title: row.title,
    icon: row.icon,
    fullWidth: row.fullWidth,
    smallText: row.smallText,
    cover: row.cover,
    ...(row.isTemplate ? { isTemplate: true } : {}),
    ...(row.locked ? { locked: true } : {}),
    position: row.position,
    version: row.version,
    createdBy: row.createdBy,
    updatedAt: row.updatedAt.toISOString(),
    trashedAt: row.trashedAt === null ? null : row.trashedAt.toISOString(),
  };
}

export function toTrashItem(row: TrashRow): TrashItem {
  return {
    id: row.id,
    title: row.title,
    teamId: row.teamId,
    trashedAt: (row.trashedAt ?? row.updatedAt).toISOString(),
    trashedBy: row.trashedBy === null ? null : UserId.parse(row.trashedBy),
    parentTitle: row.parentTitle,
    ...(row.isDatabase ? { isDatabase: true } : {}),
  };
}
