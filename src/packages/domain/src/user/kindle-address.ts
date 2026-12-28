import type { NeverLoggedTag } from "@packages/logger";
import { z } from "zod";

const KINDLE_ADDRESS_DOMAINS = ["kindle.com", "free.kindle.com"] as const;

function hasKindleDomain(address: string): boolean {
	const domain = address.slice(address.lastIndexOf("@") + 1);
	return KINDLE_ADDRESS_DOMAINS.some((allowed) => allowed === domain);
}

export const KindleAddressSchema = z
	.string()
	.trim()
	.toLowerCase()
	.pipe(z.email())
	.refine(hasKindleDomain)
	.brand<"KindleAddress" | NeverLoggedTag>();

export type KindleAddress = z.infer<typeof KindleAddressSchema>;
