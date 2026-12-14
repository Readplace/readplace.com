import type { RequestHandler } from "express";
import { AccountLockedPage, isAppShell, sendComponent, surfaceOf, withSurface } from "@packages/web-shell";
import type { BuildBannerState } from "../banner-state";
import { Base } from "../base.component";
import { isNonBoostedHtmxRequest } from "../is-non-boosted-htmx-request";

/**
 * Save-gate for a locked account (unverified past its 7-day window, flagged by
 * resolveVerificationStatus). Mounted only on the endpoints that create new
 * saved content — minting a forwarding address and saving a link to the queue —
 * so viewing emails and disabling existing addresses stay reachable while
 * locked. The lock's sole
 * purpose is to stop a new save until the email is verified, not to wall off
 * the app. Mounted after the auth guard, so a locked status implies an
 * authenticated identity.
 *
 * This deployable is session-cookie only, so the refusal is always the locked
 * screen (its unguarded /logout form, served by hutch on the same origin, is
 * the only escape); the Siren arm lives in hutch with its bearer clients.
 */
export function initRequireNotLocked(deps: { buildBannerState: BuildBannerState }): RequestHandler {
	return async (req, res, next) => {
		if (req.verificationStatus?.state !== "locked") {
			next();
			return;
		}
		if (isAppShell(req)) {
			const refusal = withSurface("/account/not-included?reason=locked", surfaceOf(req));
			if (isNonBoostedHtmxRequest(req)) {
				res.status(200).set("HX-Redirect", refusal).type("html").send("");
				return;
			}
			res.redirect(303, refusal);
			return;
		}
		if (isNonBoostedHtmxRequest(req)) {
			res.set({
				"HX-Retarget": "main",
				"HX-Reselect": "main",
				"HX-Reswap": "outerHTML show:none",
			});
		}
		sendComponent(req, res, Base(AccountLockedPage({ logoutTrackSource: "inbox-account-locked" }), await deps.buildBannerState(req)));
	};
}
