import { createHmac } from "node:crypto";
import type { UserId } from "@packages/domain/user";

export function gmailConnectOwnerTag(input: { secret: string; userId: UserId }): string {
	return createHmac("sha256", input.secret).update(`gmail-connect-owner:${input.userId}`).digest("base64url");
}
