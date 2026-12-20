import { dynamoField } from "@packages/storage-client";
import { ReadlistFilterSchema } from "@packages/domain/article";
import { OAuthGrantIdSchema } from "@packages/domain/oauth";
import { UserIdSchema } from "@packages/domain/user";
import { SUPPORTED_LOCALES } from "@packages/translations/locale";
import { z } from "zod";

/** hutch stamps `expiresAt = now + this` on every
 * session it writes; the DynamoDB TTL evicts rows past it and the read path
 * treats a lingering past-TTL row as no session. Single-sourced so the writer
 * (hutch) and every reader agree on the window. */
export const SESSION_TTL_SECONDS = 180 * 24 * 60 * 60;

/** The shape of a row in hutch's sessions table — the single contract shared by
 * hutch (which writes sessions on login) and every frontend that reads one to
 * resolve a request's login state. `emailVerified` is a `dynamoField` because
 * DynamoDB stores a missing boolean as absent, not false. */
export const SessionRow = z.object({
	sessionId: z.string(),
	userId: UserIdSchema,
	expiresAt: z.number(),
	emailVerified: dynamoField(z.boolean()),
	readlistFilter: dynamoField(ReadlistFilterSchema),
	oauthGrantId: dynamoField(OAuthGrantIdSchema),
	adminMfaVerifiedAt: dynamoField(z.number()),
	ageLocked: dynamoField(z.boolean()),
	locale: dynamoField(z.enum(SUPPORTED_LOCALES)),
	systemLocale: dynamoField(z.enum(SUPPORTED_LOCALES)),
});
