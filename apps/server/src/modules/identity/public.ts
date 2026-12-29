export { identityRoutes } from "./routes.ts";
export { createAuth } from "../../infra/auth/instance.ts";
export { findUserByEmail, getUsersByIds } from "./users.ts";
export { createPasskeyService } from "./passkeys/service.ts";
export { firstAccountLink, requestSetupLink } from "./setup/link.ts";
export { createSetupService } from "./setup/service.ts";
export { createEmailVerificationService, type EmailVerificationService } from "./email-verification.ts";
export { createProfileService, type ProfileService } from "./service.ts";
export type { Auth, AuthUser } from "../../infra/auth/port.ts";
