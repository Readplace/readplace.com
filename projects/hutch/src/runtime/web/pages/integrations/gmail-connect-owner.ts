import { createHmac } from "node:crypto";
import type { UserId } from "@packages/domain/user";
import { gmailStateSubkey } from "./gmail-state-subkey";

export function gmailConnectOwnerTag(input: { secret: string; userId: UserId }): string {
	return createHmac("sha256", gmailStateSubkey({ secret: input.secret, purpose: "connect-owner" })).update(input.userId).digest("base64url");
}
