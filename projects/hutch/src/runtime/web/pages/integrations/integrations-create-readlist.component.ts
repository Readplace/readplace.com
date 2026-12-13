import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type AppSurface, render, withInternalTracking, withSurface } from "@packages/web-shell";
import { READLIST_CREATE_REFUSAL_MESSAGES, type ReadlistCreateRefusal } from "../readlist/readlist.error";
import { renderReadlistCreateInline } from "../readlist/readlist-create.component";
import { READLIST_CREATE_PATH } from "../readlist/readlist.url";

const TEMPLATE = readFileSync(join(__dirname, "integrations-create-readlist.template.html"), "utf-8");

export function renderConnectorsCreateReadlist(input: { surface: AppSurface; refusal: ReadlistCreateRefusal | undefined }): string {
	return render(TEMPLATE, {
		formHtml: renderReadlistCreateInline({
			action: withSurface(withInternalTracking(READLIST_CREATE_PATH, { source: "connectors", content: "create-readlist" }), input.surface),
			value: "",
			error: input.refusal === undefined ? undefined : READLIST_CREATE_REFUSAL_MESSAGES[input.refusal],
			hiddenFields: [{ name: "next", value: "preferences" }],
			smart: { checked: true, purpose: "" },
		}),
	});
}
