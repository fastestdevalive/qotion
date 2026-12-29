// @tn/core/contracts — every shape that crosses a process or persists. Explicit named exports only.

export { CollectionId, ConsentId, FileId, InvitationId, OptionId, PageId, PropertyId, RowId, TeamId, UserId, Uuid, ViewId, WorkspaceId } from "./ids.ts";

export { ApiError, ERROR_STATUS, ErrorCode, type KnownErrorCode } from "./errors.ts";

export { type EventContract, type ToolContract, defineEvent, defineTool } from "./docs.ts";

export { OpenApiDocument } from "./api/v1/openapi.ts";
export { ACCOUNT_HEADER, IF_MATCH_HEADER, IfMatchHeaders, MUTATION_HEADER, USER_HEADER } from "./api/v1/headers.ts";
export { Health } from "./api/v1/health.ts";
export { Meta } from "./api/v1/meta.ts";
export { AccountsResponse, DeviceAccount, GoogleCallbackQuery, GoogleSignInRequest, GoogleSignInResponse, MAX_DEVICE_ACCOUNTS, Redirect, SafeNextPath } from "./api/v1/accounts.ts";
export { AuthSignInResponse, BackupCodesResponse, ChangePasswordRequest, EmailSignInRequest, EmailSignUpRequest, FinishPasswordSetupRequest, FinishPasswordSetupResponse, MIN_PASSWORD_LENGTH, SessionIdParam, SessionInfo, SessionsListResponse, TwoFactorEnableResponse, TwoFactorPasswordRequest, TwoFactorVerifyRequest, TwoFactorVerifySetupRequest, VerifyEmailRequest } from "./api/v1/auth.ts";
export { AdminBanUserRequest, AdminCreateUserRequest, AdminSetRoleRequest, AdminUserIdParam, AdminUsersListResponse, AdminUserSummary, RegistrationSettingsResponse, UpdateRegistrationSettingsRequest, UserRole } from "./api/v1/admin.ts";
export { DISPLAY_NAME_MAX, MeResponse, UpdateMeRequest } from "./api/v1/me.ts";
export { AddPasskeyRequest, ConfirmPasskeyChangeRequest, FinishPasskeySignInRequest, FinishSetupRequest, PASSKEY_NAME_MAX, Passkey, PasskeyAssertion, PasskeyAttestation, PasskeyChange, PasskeyChangeRequest, PasskeyCreationOptions, PasskeyIdParam, PasskeyList, PasskeyRequestOptions, ReadSetupLinkRequest, RenamePasskeyRequest, SetupAccount, SetupLinkInfo, StartSetupRequest } from "./api/v1/passkeys.ts";
export { TeamSummary, WorkspaceDetail, WorkspaceParams, WorkspacesResponse, WorkspaceSummary } from "./api/v1/workspaces.ts";
export { LastWorkspaceResponse, PrefsResponse, PrefsResponseRead, PutLastWorkspaceRequest, PutPrefsRequest } from "./api/v1/prefs.ts";
export { MailItem, TestOutbox, TestOutboxQuery, TestSignInRequest, TestSignInResponse } from "./api/v1/test.ts";

export { CreatePageInput, DeletePageResponse, DuplicatePageInput, DuplicatePageResponse, EmptyBody, ICON_MAX, MovePageInput, MovePageResponse, PageDetail, PageResponse, PageSummary, PageTree, PatchPageInput, RestorePageResponse, TITLE_MAX, TeamRef, TrashPageResponse, Breadcrumb, parseTeamVisibility } from "./api/v1/pages.ts";
export { DeleteFavoriteResponse, FavoriteItem, FavoriteList, FavoriteResponse, ReorderFavoriteInput } from "./api/v1/favorites.ts";
export { TrashItem, TrashList } from "./api/v1/trash.ts";
export { SearchHit, SearchResponse } from "./api/v1/search.ts";
export { CreateFileInput, CreateFileResponse, FILE_STATUSES, FileMeta, FileResponse, FileStatus, UploadInstruction, parseFileStatus } from "./api/v1/files.ts";
export { FileIdParam, PageIdParam, SEARCH_Q_MAX, SearchQuery, TRASH_PAGE_LIMIT, TrashQuery, UploadTokenQuery, WorkspaceFileParams, WorkspacePageParams } from "./api/v1/params.ts";

export { BLOCK_TYPES, type BlockType, DOC_FRAGMENT, DOC_SCHEMA_VERSION } from "./doc/schema.ts";
export { DocBlock } from "./doc/blocks.ts";
export { InlineContent, InlineDateMention, InlineLink, InlineMention, InlineStyles, InlineText } from "./doc/inline.ts";
export { isAllowedHref, isAllowedMediaUrl } from "./doc/links.ts";
export { type BlockTree, DOC_LIMITS, type DocLimitResult, checkDocLimits } from "./doc/limits.ts";

export { CollabAwarenessUser, CollabConnectQuery, CollabReadOnlyReason, CollabStatelessMessage, type CollabStatelessRead, parseCollabStateless } from "./collab/v1.ts";

export { PAGE_EVENT_FIELDS, ParentType, type PageEventName } from "./events/page-events.ts";
export { PROTOCOL, PageEvent, type ServerMessageRead, WsCaughtUp, WsClientMessage, WsConnectQuery, WsError, WsHello, WsPageCreated, WsPageDeleted, WsPageLeft, WsPageMoved, WsPageRestored, WsPageTrashed, WsPageUpdated, WsPing, WsPong, WsReset, WsServerMessage, WsUpgradeRequired, eventsV1JsonSchema, parseServerMessage } from "./events/v1.ts";
export { StoredCollectionTemplatesChanged, StoredEvent, StoredPageCreated, StoredPageDeleted, StoredPageMoved, StoredPageRestored, StoredPageTrashed, StoredPageUpdated, WORKSPACE_WIDE_EVENTS, parseStoredEvent, storedCollectionTemplatesChanged, storedPageCreated, storedPageDeleted, storedPageMoved, storedPageRestored, storedPageTrashed, storedPageUpdated } from "./events/stored.ts";

export { DeriveBlocksPayload, parseDeriveBlocksPayload } from "./jobs/derive-blocks.ts";
export { PurgeTrashPayload, parsePurgeTrashPayload } from "./jobs/purge-trash.ts";
export { FileThumbnailPayload, parseFileThumbnailPayload } from "./jobs/file-thumbnail.ts";
export { FileGcPayload, parseFileGcPayload } from "./jobs/file-gc.ts";
export { JOB_NAMES, JOB_PAYLOADS, type JobName, type JobPayload, isJobName, parseJobPayload } from "./jobs/index.ts";

export { OptionColor } from "./stored/colors.ts";
export { SafeUrl } from "./stored/url.ts";
export { PAGE_COVER_GALLERY_ID_MAX, PageCover, parsePageCover } from "./stored/page-cover.ts";
export { CreateTemplateBody, DeleteTemplateResponse, ListTemplatesResponse, MoveTemplateBody, SetDefaultTemplateBody, TemplateSummary } from "./api/v1/templates.ts";
export { ApplyPageTemplateBody, ListPageTemplatesQuery, ListPageTemplatesResponse, PageTemplate, PageTemplateBlock, PageTemplateId, PageTemplateLayout, type PageTemplateChip } from "./api/v1/page-templates.ts";
export { NotionTemplate } from "./import/notion-export.ts";
export { MOVE_BLOCKS_MAX, MoveBlocksBody, MoveBlocksResponse } from "./api/v1/blocks.ts";
export { COMMENTS_BLOCKS_MOVED_MAX, CommentsBlocksMovedV1 } from "./jobs/comments-blocks-moved.ts";
export { RichText, RichTextSpan } from "./stored/rich-text.ts";
export { DateValue, DayKey, Instant, parseDateValue } from "./stored/date.ts";
export { ActorKind, TeamKind, TeamRole, TeamVisibility, TokenScope, WorkspaceRole } from "./stored/tenancy.ts";
export {
  DEFAULT_THEME,
  type StoredThemePrefs,
  THEME_ACCENT_REV,
  ThemeAccent,
  ThemeLevel,
  ThemeMode,
  ThemePrefs,
  parseStoredThemePrefs,
  parseThemePrefs,
  stampTheme,
} from "./stored/theme.ts";

export { ViewCalculation } from "./stored/view-config.ts";
export { MAX_PLAIN_VALUE, MultiSelectValue, PlainValue } from "./stored/property-value.ts";
export { MAX_PEOPLE_PER_VALUE, PersonValue, parsePersonValue } from "./stored/person-value.ts";
export { MAX_ROLLUP_ITEMS, ROLLUP_ITEM_MAX, RollupFunction, type RollupKind, RollupValue, RowRollups, parseRollupValue, rollupKind } from "./stored/rollup.ts";
export { MAX_RELATED, RelationConfig, RelationLimit, RelationPair, RelationValue, parseRelationValue } from "./stored/relation.ts";
export { NotificationAssignment } from "./api/v1/notifications-assignment.ts";
export { OPTION_PROPERTY_TYPES } from "./stored/property-def.ts";
export { MAX_FORMULA_LENGTH, MAX_OPTIONS, NumberFormat, PropertyDef, PropertyType, SelectOption, StatusGroup, StatusGroupId } from "./stored/property-def.ts";
export { COMPUTED_PROPERTY_TYPES, type ComputedPropertyType, isComputedPropertyType } from "./stored/property-def.ts";
export { type PropertyDefParsed, type UnknownPropertyDef, parsePropertyDef } from "./stored/property-def-tolerant.ts";
export { PropertyValue, parsePropertyValue } from "./stored/property-value.ts";
export { FILE_NAME_MAX, FileItem, FilesValue, MAX_FILES_PER_VALUE, parseFilesValue } from "./stored/files-value.ts";
export { CardPreview } from "./stored/view-config-board.ts";
export { ROW_PREVIEW_MAX_BYTES, ROW_PREVIEW_MAX_LINES, ROW_PREVIEW_TEXT_MAX, RowPreview, parseRowPreview } from "./stored/row-preview.ts";

export { FILTER_LIMITS, FilterGroup, FilterGroupOperator, FilterOperator, FilterRule, type FilterTreeNode, FilterValue, QuickFilter, RelativeDay, RelativeRange, measureFilter } from "./stored/filter.ts";
export { type FilterGroupParsed, type FilterNodeParsed, type UnsupportedNode, isUnsupported } from "./stored/filter-tolerant.ts";
export { ViewConfig, type ViewConfigParsed, ViewType, parseViewConfig, serializeViewConfig } from "./stored/view-config.ts";

// Databases (collections, properties, views, rows)
export { COLLECTION_DESCRIPTION_MAX, COLLECTION_TITLE_MAX, COLLECTIONS_LIST_LIMIT_DEFAULT, COLLECTIONS_LIST_LIMIT_MAX, Collection, CollectionBundle, CollectionListItem, CreateCollectionBody, DuplicateCollectionBody, GetCollectionQuery, ListCollectionsQuery, ListCollectionsResponse, PatchCollectionBody } from "./api/v1/collections.ts";
export { CreatePropertyBody, DeletePropertyBody, IfMatchHeader, MovePropertyBody, PROPERTY_NAME_MAX, Property, PropertyResponse, PutPropertyBody, PutPropertyResponse } from "./api/v1/properties.ts";
export { CreateViewBody, DeleteViewBody, DeleteViewResponse, MoveViewBody, PutViewBody, View, ViewConfigInput, ViewResponse } from "./api/v1/views.ts";
export { CreateRowBody, CreateRowResponse, IfMatchOptionalHeader, PatchRowBody, PatchRowResponse, ROWS_IDS_MAX, ROWS_LIMIT_DEFAULT, ROWS_LIMIT_MAX, Row, RowProps, RowsPage, RowsQuery } from "./api/v1/rows.ts";
export { RELATED_MAX, ROW_REFS_LIMIT_DEFAULT, ROW_REFS_LIMIT_MAX, RelatedRef, RelatedRefs, RowRefsQuery, RowRefsResponse } from "./api/v1/rows-related.ts";
export { DbConflictReason, DbValidationReason } from "./errors.ts";
export { type ValueCheck, validatePropertyValue } from "./stored/property-value-strict.ts";
export { DB_EVENT_FIELDS, DbEvent, type DbEventName, WsCollectionTemplatesChanged, WsCollectionUpdated, WsPropertyCreated, WsPropertyDeleted, WsPropertyUpdated, WsRowCreated, WsRowMoved, WsRowUpdated, WsViewCreated, WsViewDeleted, WsViewUpdated } from "./events/db-events.ts";
export { STORED_CHANGED_MAX_BYTES, STORED_OPTIONAL_OBJECT_MAX_BYTES, StoredCollectionUpdated, StoredPropertyCreated, StoredPropertyDeleted, StoredPropertyUpdated, StoredRowCreated, StoredRowMoved, StoredRowUpdated, StoredViewCreated, StoredViewDeleted, StoredViewUpdated, storedCollectionUpdated, storedPropertyCreated, storedPropertyDeleted, storedPropertyUpdated, storedRowCreated, storedRowMoved, storedRowUpdated, storedViewCreated, storedViewDeleted, storedViewUpdated } from "./events/stored.ts";
export { DeriveRowSearchV1, DERIVE_ROW_SEARCH_MAX_ROWS, parseDeriveRowSearchV1 } from "./jobs/derive-row-search.ts";
export { DeriveEmbedsV1, parseDeriveEmbedsV1 } from "./jobs/derive-embeds.ts";
export { SweepOrphanInlineV1, parseSweepOrphanInlineV1 } from "./jobs/sweep-orphan-inline.ts";

// Invitations, teams, members, shared workspaces
export { AcceptInvitationRequest, AcceptInvitationResponse, CreateInvitationRequest, CreateInvitationResponse, DeclineInvitationRequest, Invitation, InvitationIdParam, InvitationLinkResponse, InvitationStatus, InvitationStatusRead, InviteMode, InviteRole, ListInvitationsResponse, MyInvitation, MyInvitationList, PreviewInvitationRequest, PreviewInvitationResponse } from "./api/v1/invitations.ts";
export { ListMembersResponse, Member, UpdateMemberRoleRequest, UpdateMemberRoleResponse } from "./api/v1/members.ts";
export { AddTeamMemberRequest, CreateTeamRequest, DeleteTeamRequest, JoinTeamResponse, JoinTeamStatus, ListTeamJoinRequestsResponse, ListTeamMembersResponse, ListTeamsResponse, TeamJoinRequest, TeamListItem, TeamMember, TeamMemberResponse, TeamResponse, UpdateTeamMemberRoleRequest, UpdateTeamRequest } from "./api/v1/teams.ts";
export { CreateWorkspaceRequest, CreateWorkspaceResponse, DeleteWorkspaceRequest, UpdateWorkspaceRequest, UpdateWorkspaceResponse } from "./api/v1/workspaces-manage.ts";
export { SendInviteEmailV1, parseSendInviteEmailV1 } from "./jobs/send-invite-email.ts";
export { ACTIVITY_DIFF_SCHEMAS, ACTIVITY_DIFF_VERBS, type ActivityDiff, type ActivityDiffVerb, CommentCreatedDiffV1, InvitationAcceptedDiffV1, InvitationCreatedDiffV1, InvitationDeclinedDiffV1, InvitationRevokedDiffV1, MemberRemovedDiffV1, MemberRoleChangedDiffV1, TeamChangedDiffV1, TeamDeletedDiffV1, TeamMemberDiffV1, TeamMemberRoleChangedDiffV1, TeamUserDiffV1, WorkspaceChangedDiffV1, WorkspaceDeletedDiffV1, isActivityDiffVerb, parseActivityDiff } from "./stored/activity-diff.ts";

// OAuth, MCP connections, API tokens, page activity, MCP tools
export { ConsentIdParam, McpConnection, McpGrantList, OAuthConsentInfo, OAuthConsentInfoQuery, OAuthConsentRequest, OAuthConsentResponse, UpdateMcpGrantRequest } from "./api/v1/grants.ts";
export { API_TOKEN_PATTERN, ApiTokenIdParam, ApiTokenInfo, ApiTokenList, ApiTokenScope, CreateApiTokenRequest, CreateApiTokenResponse } from "./api/v1/api-tokens.ts";
export { ACTIVITY_PAGE_LIMIT, ActivityActor, ActivityItem, PageActivity, PageActivityQuery } from "./api/v1/activity.ts";
export { OAUTH_ACCESS_TOKEN_SECONDS, OAuthAuthorizeQuery, OAuthClientInfo, OAuthErrorBody, OAuthProtectedResourceMetadata, OAuthRegisterRequest, OAuthServerMetadata, OAuthTokenForm, OAuthTokenResponse } from "./api/v1/oauth.ts";
export { McpJsonRpcRequest, McpJsonRpcResponse } from "./mcp/common.ts";
export { ArchivePagesInput, ArchivePagesOutput, CreatePagesInput, CreatePagesOutput, MovePagesInput, MovePagesOutput, RestorePagesInput, RestorePagesOutput, UpdatePageInput, UpdatePageOutput } from "./mcp/write.ts";
export { CreateDatabaseInput, CreateDatabaseOutput, CreateViewInput, CreateViewOutput, UpdateDatabaseSchemaInput, UpdateDatabaseSchemaOutput, UpdateViewInput, UpdateViewOutput } from "./mcp/schema.ts";
export { FetchInput, FetchOutput, GetTeamsInput, GetTeamsOutput, ListPagesInput, ListPagesOutput, ListUsersInput, ListUsersOutput, ListWorkspacesInput, ListWorkspacesOutput, QueryDatabaseInput, QueryDatabaseOutput, SearchInput, SearchOutput } from "./mcp/read.ts";
export { MCP_TOOL_DESCRIPTIONS, MCP_TOOL_NAMES, MCP_TOOL_SCHEMAS, McpToolName, UNTRUSTED_NOTICE, type McpToolAnnotations, type McpToolSchema } from "./mcp/tools.ts";
export type { JsonPropertyValue, McpFilter, McpSort, PageRef } from "./mcp/common.ts";
export { McpGroupBy, McpQuickFilter, McpViewEntry } from "./mcp/view.ts";
export { MCP_SERVER_INSTRUCTIONS } from "./mcp/instructions.ts";

// Notion import
export { ExternalRefMeta, ImportBlock, ImportInline, NotionExport, NotionProperty, NotionRow, NotionValue, NotionView, parseExternalRefMeta, parseNotionExport } from "./import/notion-export.ts";
export { ImportReport, parseImportReport, type ImportCounts } from "./import/report.ts";
export { TestImportRequest, TestImportResponse } from "./import/test-import.ts";

// Comments, mentions, notifications, Web Push
export { CommentId, MentionId, NotificationId, PasskeyId, PushSubscriptionId, ThreadId } from "./ids.ts";
export { BlockAnchor, COMMENT_LIMITS, CommentBody, CommentSpan, parseCommentBody } from "./stored/comment-body.ts";
export { NotificationPayload, parseNotificationPayload } from "./stored/notification-payload.ts";
export { DEFAULT_NOTIFICATION_PREFS, NotificationPrefs, parseNotificationPrefs } from "./stored/notification-prefs.ts";
export { PushMessage, isSameOriginPath, parsePushMessage } from "./stored/push-message.ts";
export { Comment, CommentAuthor, CommentIdParam, CommentResponse, CreateReplyRequest, CreateThreadRequest, ListThreadsQuery, MENTIONABLE_MAX, MentionableQuery, MentionableResponse, MentionableUser, ResolveThreadRequest, Thread, ThreadIdParam, ThreadResponse, ThreadsResponse, UpdateCommentRequest } from "./api/v1/comments.ts";
export { HEAL_ANCHORS_MAX, HealAnchorItem, HealAnchorResult, HealAnchorsRequest, HealAnchorsResponse } from "./api/v1/comments.ts";
export { ThreadAnchor, ThreadAnchorBlock, ThreadAnchorInput, ThreadAnchorOut, ThreadAnchorPage, ThreadAnchorRange, ThreadAnchorUnknown, YRelPos, parseThreadAnchor } from "./stored/comment-anchor.ts";
export { ArchiveNotificationsRequest, ArchiveNotificationsResponse, ListNotificationsQuery, MARK_READ_IDS_MAX, MarkReadRequest, MarkReadResponse, NOTIFICATIONS_LIMIT_DEFAULT, NOTIFICATIONS_LIMIT_MAX, NotificationActor, NotificationIdParam, NotificationItem, NotificationList, NotificationPageParam, NotificationPrefsResponse, NotificationType, PUSH_ENDPOINT_MAX, PUSH_LABEL_MAX, PushConfig, PushStatusQuery, PushStatusResponse, PushSubscribeRequest, PushSubscribeResponse, PushUnsubscribeRequest, PushUnsubscribeResponse, PutNotificationPrefsRequest, PutWatchRequest, WatchResponse, WatchState, WorkspaceQuery } from "./api/v1/notifications.ts";
export { GetNotificationQuery, NotificationInvite } from "./api/v1/notifications-invite.ts";
export { NotificationItemRead, NotificationListRead } from "./api/v1/notifications-read.ts";
export { COMMENT_CHANGES, COMMENT_EVENT_FIELDS, CommentEvent, type CommentEventName, NOTICE_READ_IDS_MAX, ANCHORS_HEALED_MAX, WsCommentAnchorsHealed, WsCommentCreated, WsCommentUpdated, WsFavoritesChanged, WsNotice, WsNoticeCreated, WsNoticeRead, WsNoticeRemoved, WsRowDerived, WsWorkspaceUpdated } from "./events/comment-events.ts";
export { StoredCommentAnchorsHealed, StoredCommentCreated, StoredCommentUpdated, storedCommentAnchorsHealed, storedCommentCreated, storedCommentUpdated } from "./events/stored.ts";
export { NotifyActivityV1, parseNotifyActivityV1 } from "./jobs/notify-activity.ts";
export { NOTIFY_MENTIONS_MAX, NotifyMentionsV1, parseNotifyMentionsV1 } from "./jobs/notify-mentions.ts";
export { NotifyAssignedV1, parseNotifyAssignedV1 } from "./jobs/notify-assigned.ts";
export { RelationSyncV1, parseRelationSyncV1 } from "./jobs/relation-sync.ts";
export { RelationPairV1, parseRelationPairV1 } from "./jobs/relation-pair.ts";
export { NotifyPushV1, parseNotifyPushV1 } from "./jobs/notify-push.ts";
export { NotifyEmailV1, parseNotifyEmailV1 } from "./jobs/notify-email.ts";
export { DailyDigestTickV1, parseDailyDigestTickV1 } from "./jobs/daily-digest-tick.ts";
export { DailyDigestV1, parseDailyDigestV1 } from "./jobs/daily-digest.ts";
export { CommentsPurgeOrphansV1, parseCommentsPurgeOrphansV1 } from "./jobs/comments-purge-orphans.ts";
export { NotificationsPurgeOrphansV1, parseNotificationsPurgeOrphansV1 } from "./jobs/notifications-purge-orphans.ts";
export { PurgeWorkspacesV1, parsePurgeWorkspacesV1 } from "./jobs/purge-workspaces.ts";
export { CreateCommentInput, CreateCommentOutput, GetCommentsInput, GetCommentsOutput } from "./mcp/tools.ts";
