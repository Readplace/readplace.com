import { INBOX_PATH } from "@packages/domain/inbox";
import { readerTranslator } from "@packages/translations/reader-locale";
import { inbox } from "@packages/translations/inbox";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, renderAlert, renderToast } from "@packages/web-shell";
import type { AppSurface, PageBody } from "@packages/web-shell";
import { NATIVE_APP_CLOSE_HREF } from "../../native-app-close";
import { renderInboxArticlesPanel } from "./inbox-articles-panel.component";
import { renderInboxExcludedPanel } from "./inbox-excluded-panel.component";
import type { MailTabKey } from "./inbox-email-detail.url";
import { buildInboxEmailIframeSrcdoc } from "./inbox-email-iframe-srcdoc";
import { renderInboxLiveStatus } from "./inbox-live-status.component";
import { renderInboxMailTabs } from "./inbox-mail-tabs.component";
import { emailDetailOnSurface } from "./inbox-email-surface";
import { INBOX_EMAIL_DETAIL_STYLES } from "./inbox-email-detail.styles";
import type {
	InboxEmailDetailViewModel,
	InboxStatusToast,
} from "./inbox-email-detail.viewmodel";

const { t } = readerTranslator(inbox);

const INBOX_EMAIL_DETAIL_TEMPLATE = readFileSync(
	join(__dirname, "inbox-email-detail.template.html"),
	"utf-8",
);

const INBOX_EMAIL_VIEW_PANEL_TEMPLATE = readFileSync(
	join(__dirname, "inbox-email-view-panel.template.html"),
	"utf-8",
);

function renderViewPanel(vm: InboxEmailDetailViewModel): string {
	return render(INBOX_EMAIL_VIEW_PANEL_TEMPLATE, {
		canRenderBody: vm.canRenderBody,
		unavailableAlertHtml: renderAlert({
			key: "email-unavailable",
			content: {
				variant: "error",
				title: { text: vm.unavailableAlert.title, element: "p" },
				message: { text: vm.unavailableAlert.body },
			},
		}),
		viewSrcdoc: vm.canRenderBody
			? buildInboxEmailIframeSrcdoc({
					bodyHtml: vm.bodyHtml,
					imagesCdnBaseUrl: vm.imagesCdnBaseUrl,
				})
			: "",
	});
}

const PANEL_RENDERERS: Record<MailTabKey, (vm: InboxEmailDetailViewModel) => string> = {
	view: renderViewPanel,
	articles: (vm) => renderInboxArticlesPanel(vm.articles),
	excluded: (vm) => renderInboxExcludedPanel(vm.excluded),
};

/** Long enough to read the confirmation after a save or a report, short enough
 * not to sit over the card list. Matches the queue's status toast. */
const STATUS_TOAST_DISMISS_MS = 6000;

export function renderInboxStatusToast(toast: InboxStatusToast): string {
	return renderToast({
		message: toast.message,
		dismissMs: STATUS_TOAST_DISMISS_MS,
		actions:
			toast.undo === undefined
				? []
				: [{ method: "POST", url: toast.undo.url, label: t("emailDetail.toast.undo"), fields: toast.undo.fields }],
	});
}

const MENU_SCRIPT = `<script src="/client-dist/menu.client.js" defer></script>`;

export function InboxEmailDetailPage(
	detail: InboxEmailDetailViewModel,
	surface: AppSurface,
): PageBody {
	const vm = emailDetailOnSurface(detail, surface);
	const back = surface.appShell
		? { href: NATIVE_APP_CLOSE_HREF, label: t("emailDetail.appBack") }
		: { href: vm.backHref, label: t("emailDetail.back") };
	const panelHtml = PANEL_RENDERERS[vm.activeTab](vm);
	const tabsHtml = renderInboxMailTabs({ tabs: vm.tabs, oob: false });
	// Empty on load and never a swap target: the poll routes write into it.
	const liveStatusHtml = renderInboxLiveStatus({ message: "", oob: false });
	const statusToastHtml =
		vm.statusToast === undefined ? "" : renderInboxStatusToast(vm.statusToast);
	return {
		seo: {
			title: t("emailDetail.seo.title"),
			description: t("emailDetail.seo.description"),
			canonicalUrl: INBOX_PATH,
			// Personal data: never index a user's received mail.
			robots: "noindex, nofollow",
		},
		styles: INBOX_EMAIL_DETAIL_STYLES,
		bodyClass: "page-inbox",
		scripts: surface.appShell ? MENU_SCRIPT : undefined,
		content: {
			html: render(INBOX_EMAIL_DETAIL_TEMPLATE, {
				...vm,
				back,
				panelHtml,
				tabsHtml,
				liveStatusHtml,
				statusToastHtml,
			}),
		},
	};
}
