import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NotFoundPage, type PageBody, render } from "@packages/web-shell";
import { NATIVE_APP_CLOSE_HREF } from "../../native-app-close";

const TEMPLATE = readFileSync(join(__dirname, "inbox-email-not-found-app.template.html"), "utf-8");

export function InboxEmailNotFoundAppPage(input: { trackSource: string }): PageBody {
	return {
		...NotFoundPage(input),
		content: { html: render(TEMPLATE, { closeHref: NATIVE_APP_CLOSE_HREF }) },
	};
}
