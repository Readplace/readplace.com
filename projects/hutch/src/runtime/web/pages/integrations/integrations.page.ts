import assert from "node:assert";
import type { Request, RequestHandler, Response, Router } from "express";
import express from "express";
import { isAppShell, keepAppSurface, requireCspNonce, sendComponent, surfaceOf } from "@packages/web-shell";
import { countLiveCappedAddresses } from "@packages/domain/inbox";
import type { InboxAddressStore } from "@packages/domain/inbox";
import { UserIdSchema } from "@packages/domain/user";
import type { FindUserById } from "@packages/provider-contracts/auth";
import { type GetEffectiveAccess, hasPaidFeatures } from "@packages/subscription-access";
import type { ListConnectedOAuthClients } from "../../../domain/oauth/connected-oauth-clients";
import { Base, ChromelessPage } from "../../base.component";
import { APP_BACK_LINK } from "../../shared/native-app-links";
import type { BuildBannerState } from "../../banner-state";
import { upgradeOfferFor } from "../../shared/upgrade-offer/upgrade-offer";
import { type GmailConnectContext, registerGmailConnectRoutes } from "./gmail-connect.page";
import { canConnectGmail } from "./gmail-connection-access";
import type { GmailIntegrationDependencies } from "./gmail-integration.types";
import { initGmailOAuthConsent } from "./gmail-oauth-consent";
import { registerGmailPageRoutes } from "./gmail.page";
import { IntegrationsIndexPage } from "./integrations-index.component";
import { toIntegrationsIndexViewModel } from "./integrations-index.viewmodel";
import { renderConnectorsCreateReadlist } from "./integrations-create-readlist.component";
import { READLIST_CREATE_ERROR_QUERY, ReadlistCreateRefusalSchema } from "../readlist/readlist.error";
import type { LogError } from "@packages/logger";

interface IntegrationsDependencies {
	buildBannerState: BuildBannerState;
	requireAuth: RequestHandler;
	requireNotLocked: RequestHandler;
	requirePaidFeatures: RequestHandler;
	getEffectiveAccess: GetEffectiveAccess;
	appOrigin: string;
	secureCookies: boolean;
	logError: LogError;
	now: () => Date;
	gmail: GmailIntegrationDependencies | undefined;
	listInboxAddresses: InboxAddressStore["listAddressesByUserId"];
	listConnectedOAuthClients: ListConnectedOAuthClients;
	findUserById: FindUserById;
}

export function initIntegrationsRoutes(deps: IntegrationsDependencies): {
	newsletters: Router;
	gmailCallback: Router;
} {
	const router = express.Router();
	router.use(keepAppSurface);
	const callbackRouter = express.Router();
	const gmail = deps.gmail;

	if (gmail !== undefined) {
		const consent = initGmailOAuthConsent({
			gmail,
			appOrigin: deps.appOrigin,
			secureCookies: deps.secureCookies,
			now: deps.now,
		});
		const context: GmailConnectContext = {
			logError: deps.logError,
			now: deps.now,
			requireAuth: deps.requireAuth,
			requireNotLocked: deps.requireNotLocked,
			getEffectiveAccess: deps.getEffectiveAccess,
			consent,
		};
		registerGmailConnectRoutes({ router, callbackRouter }, gmail, context);
		registerGmailPageRoutes(router, gmail, {
			buildBannerState: deps.buildBannerState,
			requireAuth: deps.requireAuth,
			requireNotLocked: deps.requireNotLocked,
			requirePaidFeatures: deps.requirePaidFeatures,
			getEffectiveAccess: deps.getEffectiveAccess,
			now: deps.now,
		});
	}

	router.get("/", deps.requireAuth, async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = UserIdSchema.parse(req.userId);
		const [connection, addresses, access, connectedClients, user] = await Promise.all([
			gmail?.gmailConnectionStore.findConnectionByUserId(userId),
			deps.listInboxAddresses(userId),
			deps.getEffectiveAccess(userId),
			deps.listConnectedOAuthClients(userId),
			deps.findUserById(userId),
		]);
		const vm = toIntegrationsIndexViewModel({
			connection,
			canConnectGmail: canConnectGmail(access),
			paidFeaturesLocked: !hasPaidFeatures(access),
			offer: upgradeOfferFor({ req, access }),
			activeCustomEmailCount: countLiveCappedAddresses(addresses),
			connectedClientIds: connectedClients.map((row) => row.client.id),
			error: typeof req.query.error === "string" ? req.query.error : undefined,
			notice: typeof req.query.notice === "string" ? req.query.notice : undefined,
			surface: surfaceOf(req),
			backLink: isAppShell(req) ? { href: APP_BACK_LINK.topHref, label: APP_BACK_LINK.label } : undefined,
			createReadlistHtml: isAppShell(req) && hasPaidFeatures(access)
				? renderConnectorsCreateReadlist({ surface: surfaceOf(req), refusal: ReadlistCreateRefusalSchema.optional().catch(undefined).parse(req.query[READLIST_CREATE_ERROR_QUERY]) })
				: "",
			kindleConfigured: user?.kindleAddress !== undefined,
		});
		const bannerState = await deps.buildBannerState(req, { preFetchedAccess: access, upgradeSource: "connectors" });
		if (isAppShell(req)) {
			sendComponent(req, res, ChromelessPage(IntegrationsIndexPage(vm), {
				changelogBanner: bannerState.changelogBanner,
				currentPath: bannerState.currentPath,
				appearance: bannerState.appearance,
				cspNonce: requireCspNonce(req),
			}));
			return;
		}
		sendComponent(req, res, Base(IntegrationsIndexPage(vm), bannerState));
	});

	return { newsletters: router, gmailCallback: callbackRouter };
}
