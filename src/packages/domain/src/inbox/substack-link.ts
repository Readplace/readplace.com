import { z } from "zod";

const RedirectPayload = z.object({ e: z.string() });

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

function followRedirect(href: string): string {
	const token = /substack\.com\/redirect\/2\/([^?#]+)/.exec(href);
	if (token === null) return href;
	for (const part of token[1].split(".")) {
		const payload = RedirectPayload.safeParse(
			parseJson(Buffer.from(part, "base64url").toString("utf8")),
		);
		if (payload.success) return payload.data.e;
	}
	return href;
}

export function substackLinkDestination(href: string): URL | undefined {
	const destination = followRedirect(href);
	return URL.canParse(destination) ? new URL(destination) : undefined;
}
