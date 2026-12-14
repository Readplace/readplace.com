import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { IconName } from "@packages/ui-icons";
import { hutchReader } from "@packages/translations/hutch-reader";
import { readerTranslator } from "@packages/translations/reader-locale";
import { type AlertContent, type AppSurface, CLICK_SURFACES, render, renderAlert, withInternalTracking, withSurface } from "@packages/web-shell";
import { ACCOUNT_KINDLE_SECTION_HREF } from "../../pages/account/account.url";
import {
	SEND_EPUB_DESTINATION_QUERY,
	SEND_EPUB_PATH,
	SEND_EPUB_READY_QUERY,
	SEND_EPUB_STATUSES,
	SEND_EPUB_STATUS_QUERY,
	type SendEpubStatus,
} from "../../pages/send-epub/send-epub.url";
import type { SendEpubDestination } from "./send-epub-email";

const FORMS_TEMPLATE = readFileSync(join(__dirname, "send-epub-forms.template.html"), "utf-8");
const NOTICE_LINK_TEMPLATE = readFileSync(join(__dirname, "send-epub-notice-link.template.html"), "utf-8");

const { t } = readerTranslator(hutchReader);

type SendEpubPlacement = "menu" | "end-cta";

type SendEpubSource = "view-end-cta" | "reader";

export interface SendEpubActions {
	articleUrl: string;
	returnPath: string;
	ready: SendEpubDestination | undefined;
	source: SendEpubSource;
	surface: AppSurface;
}

const DestinationSchema = z.enum(["kindle", "self"]);

const SendEpubQuerySchema = z.looseObject({
	[SEND_EPUB_READY_QUERY]: DestinationSchema.optional().catch(undefined),
	[SEND_EPUB_STATUS_QUERY]: z.enum(SEND_EPUB_STATUSES).optional().catch(undefined),
	[SEND_EPUB_DESTINATION_QUERY]: DestinationSchema.optional().catch(undefined),
});

interface SendEpubRequestState {
	ready: SendEpubDestination | undefined;
	status: { status: SendEpubStatus; destination: SendEpubDestination } | undefined;
}

export function sendEpubRequestState(query: unknown): SendEpubRequestState {
	const parsed = SendEpubQuerySchema.parse(query);
	const status = parsed[SEND_EPUB_STATUS_QUERY];
	const destination = parsed[SEND_EPUB_DESTINATION_QUERY];
	return {
		ready: parsed[SEND_EPUB_READY_QUERY],
		status: status === undefined || destination === undefined ? undefined : { status, destination },
	};
}

function destinations(): readonly { destination: SendEpubDestination; content: string; iconName: IconName; label: string; ariaLabel: string }[] {
	return [
		{
			destination: "kindle",
			content: "send-to-kindle",
			iconName: "book",
			label: t("sendEpub.kindle.label"),
			ariaLabel: t("sendEpub.kindle.ariaLabel"),
		},
		{
			destination: "self",
			content: "email-epub",
			iconName: "mail",
			label: t("sendEpub.self.label"),
			ariaLabel: t("sendEpub.self.ariaLabel"),
		},
	];
}

export function renderSendEpubForms(input: { actions: SendEpubActions; placement: SendEpubPlacement }): string {
	const { source } = input.actions;
	const term = source === "reader" ? undefined : CLICK_SURFACES.readerPublic;
	return render(FORMS_TEMPLATE, {
		placement: input.placement,
		menu: input.placement === "menu",
		articleUrl: input.actions.articleUrl,
		returnPath: input.actions.returnPath,
		forms: destinations().map((entry) => {
			const ready = input.actions.ready === entry.destination;
			return {
				destination: entry.destination,
				iconName: entry.iconName,
				label: entry.label,
				ariaLabel: entry.ariaLabel,
				action: withSurface(withInternalTracking(SEND_EPUB_PATH, { source, content: entry.content, term }), input.actions.surface),
				afterSignup: ready,
				autofocus: ready && input.placement !== "menu",
			};
		}),
	});
}

function linkedMessage(input: { before: string; link: string; after: string; href: string }): { html: string } {
	return { html: render(NOTICE_LINK_TEMPLATE, input) };
}

const ACCOUNT_HREF = withInternalTracking("/account", { source: "send-epub-notice", content: "account" });
const ACCOUNT_KINDLE_HREF = withInternalTracking(ACCOUNT_KINDLE_SECTION_HREF, { source: "send-epub-notice", content: "kindle-settings" });

function statusAlert(status: NonNullable<SendEpubRequestState["status"]>, surface: AppSurface): AlertContent {
	switch (status.status) {
		case "sent":
			return status.destination === "kindle"
				? {
						variant: "success",
						title: { text: t("sendEpub.status.sent.kindle.title"), element: "p" },
						message: linkedMessage({
							before: t("sendEpub.status.sent.kindle.before"),
							link: t("sendEpub.status.sent.kindle.link"),
							after: t("sendEpub.status.sent.kindle.after"),
							href: withSurface(ACCOUNT_KINDLE_HREF, surface),
						}),
					}
				: {
						variant: "success",
						title: { text: t("sendEpub.status.sent.self.title"), element: "p" },
						message: { text: t("sendEpub.status.sent.self.body") },
					};
		case "rejected":
			return {
				variant: "error",
				title: { text: t("sendEpub.status.rejected.title"), element: "p" },
				message: linkedMessage({
					before: t("sendEpub.status.rejected.before"),
					link: t("sendEpub.status.rejected.link"),
					after: t("sendEpub.status.rejected.after"),
					href: withSurface(status.destination === "kindle" ? ACCOUNT_KINDLE_HREF : ACCOUNT_HREF, surface),
				}),
			};
		case "failed":
			return {
				variant: "error",
				title: { text: t("sendEpub.status.failed.title"), element: "p" },
				message: { text: t("sendEpub.status.failed.body") },
			};
		case "verify-email":
			return {
				variant: "warning",
				title: { text: t("sendEpub.status.verifyEmail.title"), element: "p" },
				message: { text: t("sendEpub.status.verifyEmail.body") },
			};
	}
}

function readyAlert(destination: SendEpubDestination): AlertContent {
	return {
		variant: "info",
		title: { text: t("sendEpub.ready.title"), element: "p" },
		message: { text: t(destination === "kindle" ? "sendEpub.ready.kindle" : "sendEpub.ready.self") },
	};
}

function noticeContent(state: SendEpubRequestState, surface: AppSurface): AlertContent | undefined {
	if (state.status !== undefined) return statusAlert(state.status, surface);
	if (state.ready !== undefined) return readyAlert(state.ready);
	return undefined;
}

export function renderSendEpubNotice(input: { state: SendEpubRequestState; surface: AppSurface }): string {
	return renderAlert({ key: "send-epub", content: noticeContent(input.state, input.surface) });
}
