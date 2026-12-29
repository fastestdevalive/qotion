import crypto from "node:crypto";
import { and, eq, gt, like } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { AppError } from "../../errors.ts";
import type { Mailer } from "../../infra/mail/port.ts";
import { user, verification } from "./tables.ts";

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const VERIFY_PREFIX = "email-verify:";
const VERIFY_TTL_MS = 1000 * 60 * 60 * 24;

export interface EmailVerificationService {
  readonly enabled: boolean;
  sendVerification(input: { email: string; name: string }): Promise<boolean>;
  verifyToken(token: string): Promise<void>;
}

export function createEmailVerificationService(deps: {
  db: Pick<Db, "orm">;
  mailer: Mailer | null;
  appUrl: string;
  newId: () => string;
  now?: () => Date;
}): EmailVerificationService {
  const now = deps.now ?? (() => new Date());
  const enabled = deps.mailer !== null;

  return {
    enabled,

    async sendVerification(input) {
      if (deps.mailer === null) return false;
      const email = input.email.trim().toLowerCase();
      const token = crypto.randomBytes(32).toString("base64url");
      const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
      const identifier = `${VERIFY_PREFIX}${tokenHash}`;
      const expiresAt = new Date(now().getTime() + VERIFY_TTL_MS);

      await deps.db.orm
        .delete(verification)
        .where(and(eq(verification.value, email), like(verification.identifier, `${VERIFY_PREFIX}%`)));

      await deps.db.orm.insert(verification).values({
        id: deps.newId(),
        identifier,
        value: email,
        expiresAt,
      });

      const link = `${deps.appUrl}/verify-email?token=${encodeURIComponent(token)}`;
      await deps.mailer.send({
        to: email,
        subject: "Verify your Qotion email address",
        text: `Hi ${input.name},\n\nClick the link below to verify your email address:\n${link}\n\nThis link expires in 24 hours.`,
        html: `<p>Hi ${escapeHtml(input.name)},</p><p><a href="${link}">Verify your email address</a></p><p>This link expires in 24 hours.</p>`,
        tag: "email-verification",
      });
      return true;
    },

    async verifyToken(token) {
      const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
      const identifier = `${VERIFY_PREFIX}${tokenHash}`;
      const current = now();
      await deps.db.orm.transaction(async (tx) => {
        const [row] = await tx
          .delete(verification)
          .where(and(eq(verification.identifier, identifier), gt(verification.expiresAt, current)))
          .returning({ value: verification.value });
        if (!row) throw new AppError("VALIDATION_FAILED", "Verification link is invalid or expired");
        await tx
          .update(user)
          .set({ emailVerified: true, updatedAt: current })
          .where(eq(user.email, row.value));
      });
    },
  };
}
