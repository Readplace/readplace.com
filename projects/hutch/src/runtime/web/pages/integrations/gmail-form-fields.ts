import { type AppSurface, surfaceFields, withInternalTracking, withSurface } from "@packages/web-shell";
import { buildGmailUrl, type GmailPickerState } from "./gmail.url";

export interface FormField {
	name: string;
	value: string;
}

export interface GmailFormAction {
	key: string;
	method: "GET" | "POST";
	action: string;
	label: string;
	variant: "primary" | "secondary" | "neutral" | "destructive";
	fields: FormField[];
	opener?: string;
}

const GMAIL_SOURCE = "integrations-gmail";

export function trackGmail(href: string, content: string): string {
	return withInternalTracking(href, { source: GMAIL_SOURCE, content });
}

function queryFields(href: string): FormField[] {
	const url = new URL(href, "https://readplace.com");
	return Array.from(url.searchParams, ([name, value]) => ({ name, value }));
}

export function gmailGetFields(state: GmailPickerState, content: string): FormField[] {
	return queryFields(trackGmail(buildGmailUrl({ ...state, discovery: "started" }), content));
}

export function gmailLinkFields(input: { state: GmailPickerState; discoveryStarted: boolean }, content: string): FormField[] {
	return queryFields(trackGmail(buildGmailUrl({ ...input.state, discovery: input.discoveryStarted ? "started" : undefined }), content));
}

export function gmailBodyFields(state: GmailPickerState): FormField[] {
	return queryFields(buildGmailUrl(state));
}

export interface GmailSurfaceLinks {
	track: (href: string, content: string) => string;
	mark: (href: string) => string;
	getFields: (state: GmailPickerState, content: string) => FormField[];
}

export function gmailLinksOn(surface: AppSurface): GmailSurfaceLinks {
	const fields = surfaceFields(surface);
	return {
		track: (href, content) => withSurface(trackGmail(href, content), surface),
		mark: (href) => withSurface(href, surface),
		getFields: (state, content) => [...gmailGetFields(state, content), ...fields],
	};
}

export function gmailActionOnSurface<Action extends { method: "GET" | "POST"; action: string; fields: FormField[] }>(action: Action, surface: AppSurface): Action {
	return {
		...action,
		action: withSurface(action.action, surface),
		fields: action.method === "GET" ? [...action.fields, ...surfaceFields(surface)] : action.fields,
	};
}
