import type { Request } from "express";
import { type BannerState, type Component, type PageBody, isAppShell, requireCspNonce } from "@packages/web-shell";
import { Base, ChromelessPage } from "./base.component";

export function PageOnSurface(input: {
	req: Request;
	page: PageBody;
	bannerState: BannerState;
}): Component {
	const { req, page, bannerState } = input;
	if (!isAppShell(req)) return Base(page, bannerState);
	return ChromelessPage(page, {
		changelogBanner: bannerState.changelogBanner,
		currentPath: bannerState.currentPath,
		appearance: bannerState.appearance,
		cspNonce: requireCspNonce(req),
	});
}
