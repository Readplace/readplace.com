import "../zod-config";
import * as z from "zod";

export const OAuthTokensSchema = z.object({
	accessToken: z.string(),
	refreshToken: z.string(),
});

export type OAuthTokens = z.infer<typeof OAuthTokensSchema>;
