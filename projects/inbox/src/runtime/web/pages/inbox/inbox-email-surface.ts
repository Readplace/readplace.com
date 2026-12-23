import type { Request } from "express";
import { type AppSurface, WEB_SURFACE, isAppShell, surfaceOf, withSurface } from "@packages/web-shell";
import type {
	ArticleCardsPage,
	InboxEmailDetailViewModel,
	InboxStatusToast,
	ReadlistLineViewModel,
} from "./inbox-email-detail.viewmodel";
import type { InboxLinkCardViewModel } from "./inbox-link-card.viewmodel";
import type { MailTab } from "./mail-tabs";

export function emailPageSurfaceOf(req: Pick<Request, "query" | "get">): AppSurface {
	return isAppShell(req) ? surfaceOf(req) : WEB_SURFACE;
}

function pollUrlOnSurface(url: string | undefined, surface: AppSurface): string | undefined {
	return url === undefined ? undefined : withSurface(url, surface);
}

function actionsOnSurface<Action extends { href: string }>(
	actions: readonly Action[],
	surface: AppSurface,
): Action[] {
	return actions.map((action) => ({ ...action, href: withSurface(action.href, surface) }));
}

export function pageLinkOnSurface(
	href: string,
	surface: AppSurface,
): { href: string; boosted: boolean } {
	return { href: withSurface(href, surface), boosted: surface.appShell };
}

export function mailTabsOnSurface(tabs: readonly MailTab[], surface: AppSurface): MailTab[] {
	return tabs.map((tab) => ({ ...tab, ...pageLinkOnSurface(tab.href, surface) }));
}

export function readlistLineOnSurface(
	line: ReadlistLineViewModel,
	surface: AppSurface,
): ReadlistLineViewModel {
	return {
		...line,
		filters: line.filters.map((filter) => ({ ...filter, ...pageLinkOnSurface(filter.href, surface) })),
	};
}

export function articleCardOnSurface(
	card: InboxLinkCardViewModel,
	surface: AppSurface,
): InboxLinkCardViewModel {
	return {
		...card,
		cardPollUrl: pollUrlOnSurface(card.cardPollUrl, surface),
		actions: actionsOnSurface(card.actions, surface),
		menuActions: actionsOnSurface(card.menuActions, surface),
		fitActions: actionsOnSurface(card.fitActions, surface),
	};
}

export function articleCardsPageOnSurface(
	page: ArticleCardsPage,
	surface: AppSurface,
): ArticleCardsPage {
	return {
		cards: page.cards.map((card) => articleCardOnSurface(card, surface)),
		showMore:
			page.showMore === undefined
				? undefined
				: {
						...page.showMore,
						detailHref: withSurface(page.showMore.detailHref, surface),
						moreUrl: withSurface(page.showMore.moreUrl, surface),
					},
	};
}

export function statusToastOnSurface(
	toast: InboxStatusToast,
	surface: AppSurface,
): InboxStatusToast {
	return {
		...toast,
		undo:
			toast.undo === undefined
				? undefined
				: { ...toast.undo, url: withSurface(toast.undo.url, surface) },
	};
}

export function emailDetailOnSurface(
	vm: InboxEmailDetailViewModel,
	surface: AppSurface,
): InboxEmailDetailViewModel {
	return {
		...vm,
		tabs: mailTabsOnSurface(vm.tabs, surface),
		statusToast:
			vm.statusToast === undefined ? undefined : statusToastOnSurface(vm.statusToast, surface),
		articles: {
			...vm.articles,
			...articleCardsPageOnSurface(vm.articles, surface),
			readlistLines: vm.articles.readlistLines.map((line) => readlistLineOnSurface(line, surface)),
			panelPollUrl: pollUrlOnSurface(vm.articles.panelPollUrl, surface),
		},
		excluded: {
			...vm.excluded,
			links: vm.excluded.links.map((link) => ({
				...link,
				actions: actionsOnSurface(link.actions, surface),
			})),
			panelPollUrl: pollUrlOnSurface(vm.excluded.panelPollUrl, surface),
		},
	};
}
