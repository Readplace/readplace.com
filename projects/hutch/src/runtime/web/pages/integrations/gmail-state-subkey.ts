import { hkdfSync } from "node:crypto";

export function gmailStateSubkey(input: { secret: string; purpose: "connect-owner" | "pkce-verifier" }): string {
	return Buffer.from(hkdfSync("sha256", input.secret, "hutch-gmail-state", input.purpose, 32)).toString("base64url");
}
