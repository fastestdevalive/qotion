export { commentsBlocksMovedJob, type CommentsBlocksMovedDeps } from "./blocks-moved.job.ts";
export { commentsPurgeOrphansJob, type CommentsPurgeOrphansDeps } from "./purge-orphans.ts";
export {
  getCommentForNotification,
  listCommentQuotes,
  listPageCommentIds,
  listPageParticipants,
  listThreadParticipants,
  locateComment,
  locateThread,
  type CommentForNotification,
} from "./queries.ts";
export { commentsPlugin, COMMENTS_RATE_LIMIT, type CommentsPluginOptions } from "./routes.ts";
export {
  createCommentsService,
  type CommentsService,
  type CommentsServiceDeps,
  type CreateThreadInput,
  type DeleteCommentInput,
  type ReplyInput,
  type ResolveInput,
  type UpdateCommentInput,
} from "./service.ts";
export { eraseThreads, hasComments } from "./lock-comments.ts";
