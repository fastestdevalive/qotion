import { z } from "zod";

// Lowercase canonical UUID text. Stored forever: never widen to uppercase or unhyphenated forms.
export const Uuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  .meta({ id: "Uuid", description: "Lowercase hyphenated UUID" });
export type Uuid = z.infer<typeof Uuid>;

export const WorkspaceId = Uuid.brand<"WorkspaceId">().meta({ id: "WorkspaceId" });
export type WorkspaceId = z.infer<typeof WorkspaceId>;

export const TeamId = Uuid.brand<"TeamId">().meta({ id: "TeamId" });
export type TeamId = z.infer<typeof TeamId>;

export const UserId = Uuid.brand<"UserId">().meta({ id: "UserId" });
export type UserId = z.infer<typeof UserId>;

export const PageId = Uuid.brand<"PageId">().meta({ id: "PageId" });
export type PageId = z.infer<typeof PageId>;

// Rows are pages: a database row id is a page id.
export const RowId = PageId;
export type RowId = PageId;

export const CollectionId = Uuid.brand<"CollectionId">().meta({ id: "CollectionId" });
export type CollectionId = z.infer<typeof CollectionId>;

export const PropertyId = Uuid.brand<"PropertyId">().meta({ id: "PropertyId" });
export type PropertyId = z.infer<typeof PropertyId>;

export const OptionId = Uuid.brand<"OptionId">().meta({ id: "OptionId" });
export type OptionId = z.infer<typeof OptionId>;

export const ViewId = Uuid.brand<"ViewId">().meta({ id: "ViewId" });
export type ViewId = z.infer<typeof ViewId>;

export const FileId = Uuid.brand<"FileId">().meta({ id: "FileId" });
export type FileId = z.infer<typeof FileId>;

export const ConsentId = Uuid.brand<"ConsentId">().meta({ id: "ConsentId" });
export type ConsentId = z.infer<typeof ConsentId>;

export const InvitationId = Uuid.brand<"InvitationId">().meta({ id: "InvitationId" });
export type InvitationId = z.infer<typeof InvitationId>;

export const ThreadId = Uuid.brand<"ThreadId">().meta({ id: "ThreadId" });
export type ThreadId = z.infer<typeof ThreadId>;

export const CommentId = Uuid.brand<"CommentId">().meta({ id: "CommentId" });
export type CommentId = z.infer<typeof CommentId>;

export const MentionId = Uuid.brand<"MentionId">().meta({ id: "MentionId" });
export type MentionId = z.infer<typeof MentionId>;

export const NotificationId = Uuid.brand<"NotificationId">().meta({ id: "NotificationId" });
export type NotificationId = z.infer<typeof NotificationId>;

export const PushSubscriptionId = Uuid.brand<"PushSubscriptionId">().meta({ id: "PushSubscriptionId" });
export type PushSubscriptionId = z.infer<typeof PushSubscriptionId>;

export const PasskeyId = Uuid.brand<"PasskeyId">().meta({ id: "PasskeyId" });
export type PasskeyId = z.infer<typeof PasskeyId>;
