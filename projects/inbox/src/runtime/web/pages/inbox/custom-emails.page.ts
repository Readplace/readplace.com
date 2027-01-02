import assert from "node:assert";
import type { Request, RequestHandler, Response, Router } from "express";
import express from "express";
import { z } from "zod";
import { sendComponent, surfaceOf, withSurface } from "@packages/web-shell";
import {
	AliasNameSchema,
	buildCustomEmailsUrl,
	countLiveCappedAddresses,
	customEmailDeliveryMode,
	DEFAULT_INBOX_ADDRESS_PURPOSE,
	EmailDeliveryModeSchema,
	INBOX_ADDRESS_MAX_PER_USER,
	InboxAddressLimitReachedError,
	InboxAddressSchema,
	isLiveAddress,
	isCappedAddress,
	NEW_CUSTOM_EMAIL_DELIVERY_MODE,
	decideAliasName,
	addressCapReached,
	parseCustomEmailsOrigin,
} from "@packages/domain/inbox";
import type { InboxAddressStore } from "@packages/domain/inbox";
import { PageOnSurface } from "../../page-on-surface";
import type { BuildBannerState } from "../../banner-state";
import { InboxPage } from "./inbox.component";
import type { LogError } from "@packages/logger";

interface CustomEmailsDependencies {
	inboxAddressStore: InboxAddressStore;
	inboxAddressDomain: string;
	logError: LogError;
	buildBannerState: BuildBannerState;
	requireNotLocked: RequestHandler;
	requirePaidFeatures: RequestHandler;
}

const AddressActionSchema = z.object({ address: InboxAddressSchema });
const SubmittedDeliverySchema = EmailDeliveryModeSchema.catch(NEW_CUSTOM_EMAIL_DELIVERY_MODE);
const CreateAddressSchema = z
	.object({ name: z.string(), delivery: SubmittedDeliverySchema })
	.catch({ name: "", delivery: NEW_CUSTOM_EMAIL_DELIVERY_MODE });
const EditDeliverySchema = AddressActionSchema.extend({ delivery: EmailDeliveryModeSchema });

export function initCustomEmailsRoutes(deps: CustomEmailsDependencies): Router {
	const router = express.Router();
	const addressesUrl = (req: Request, params: Record<string, string>) =>
		withSurface(buildCustomEmailsUrl({ origin: parseCustomEmailsOrigin(req.query), subpath: "", params }), surfaceOf(req));

	router.get("/", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const addresses = await deps.inboxAddressStore.listAddressesByUserId(req.userId);
		const createFailed = req.query.error === "create";
		const nameInvalid = req.query.error === "name";
		const nameTaken = req.query.error === "name-taken";
		const createdName = AliasNameSchema.safeParse(req.query.created);
		const updatedName = AliasNameSchema.safeParse(req.query.updated);
		// Banner shows whenever the cap is genuinely reached, not only after a
		// rejected create. error=limit stays OR'd in so a just-rejected create
		// still shows it even when the eventually-consistent live read
		// (listAddressesByUserId) briefly undercounts and would otherwise drop it.
		const limitReached =
			req.query.error === "limit" || countLiveCappedAddresses(addresses) >= INBOX_ADDRESS_MAX_PER_USER;
		const submittedName = typeof req.query.name === "string" ? req.query.name : "";
		const bannerState = await deps.buildBannerState(req);
		const page = InboxPage({
			addresses,
			createFailed,
			nameInvalid,
			nameTaken,
			limitReached,
			createdName: createdName.success ? createdName.data : undefined,
			updatedName: updatedName.success ? updatedName.data : undefined,
			submittedName,
			submittedDelivery: SubmittedDeliverySchema.parse(req.query.delivery),
			origin: parseCustomEmailsOrigin(req.query),
			paidFeaturesLocked: bannerState.paidFeaturesLocked === true,
			surface: surfaceOf(req),
		});
		sendComponent(req, res, PageOnSurface({ req, page, bannerState }));
	});

	router.post("/create", deps.requireNotLocked, deps.requirePaidFeatures, async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		const { name: requested, delivery } = CreateAddressSchema.parse(req.body);
		// Best-effort like the per-user cap — the eventually-consistent list read can
		// miss a just-minted row — so a rare racing pair may both land; harmless, since
		// the random token still keeps the two addresses distinct.
		const owned = await deps.inboxAddressStore.listAddressesByUserId(userId);
		const decision = decideAliasName({ requested, owned });
		if (!decision.ok) {
			const error: Record<string, string> =
				decision.reason === "name-taken"
					? { error: "name-taken", name: decision.name, delivery }
					: { error: "name", delivery };
			res.redirect(303, addressesUrl(req, error));
			return;
		}
		const name = decision.name;
		try {
			await deps.inboxAddressStore.createAddress({
				userId,
				domain: deps.inboxAddressDomain,
				name,
				purpose: DEFAULT_INBOX_ADDRESS_PURPOSE,
				deliveryMode: delivery,
			});
		} catch (error) {
			// Hitting the per-user cap is expected user behaviour, not a fault — echo
			// it back as a friendly message instead of logging an alerting-worthy error.
			if (error instanceof InboxAddressLimitReachedError) {
				res.redirect(303, addressesUrl(req, { error: "limit", name, delivery }));
				return;
			}
			deps.logError(
				"[Inbox] Failed to create a forwarding address",
				error instanceof Error ? error : new Error(String(error)),
			);
			res.redirect(303, addressesUrl(req, { error: "create", name, delivery }));
			return;
		}
		res.redirect(303, addressesUrl(req, { created: name }));
	});

	router.post(
		"/delivery",
		deps.requireNotLocked,
		deps.requirePaidFeatures,
		async (req: Request, res: Response) => {
			assert(req.userId, "userId required - route must be protected by requireAuth");
			const userId = req.userId;
			const parsed = EditDeliverySchema.safeParse(req.body);
			if (parsed.success) {
				const { address, delivery } = parsed.data;
				const owned = await deps.inboxAddressStore.listAddressesByUserId(userId);
				const target = owned.find((entry) => entry.address === address);
				if (target !== undefined && customEmailDeliveryMode(target) !== undefined) {
					await deps.inboxAddressStore.setAddressDeliveryMode({ userId, address, deliveryMode: delivery });
					res.redirect(303, addressesUrl(req, { updated: target.name }));
					return;
				}
			}
			res.redirect(303, addressesUrl(req, {}));
		},
	);

	router.post("/disable", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		const parsed = AddressActionSchema.safeParse(req.body);
		if (parsed.success) {
			// Confirm ownership before disabling so a forged address for someone
			// else's row never reaches the (also ownership-guarded) store write.
			const owned = await deps.inboxAddressStore.listAddressesByUserId(userId);
			const target = owned.find((entry) => entry.address === parsed.data.address);
			if (target !== undefined && isCappedAddress(target)) {
				await deps.inboxAddressStore.disableAddress({ userId, address: parsed.data.address });
			}
		}
		res.redirect(303, addressesUrl(req, {}));
	});

	router.post(
		"/enable",
		deps.requireNotLocked,
		deps.requirePaidFeatures,
		async (req: Request, res: Response) => {
			assert(req.userId, "userId required - route must be protected by requireAuth");
			const userId = req.userId;
			const parsed = AddressActionSchema.safeParse(req.body);
			if (parsed.success) {
				const owned = await deps.inboxAddressStore.listAddressesByUserId(userId);
				const target = owned.find((entry) => entry.address === parsed.data.address);
				if (target !== undefined && isCappedAddress(target) && !isLiveAddress(target)) {
					if (addressCapReached({ purpose: target.purpose, owned })) {
						res.redirect(303, addressesUrl(req, { error: "limit" }));
						return;
					}
					await deps.inboxAddressStore.enableAddress({ userId, address: parsed.data.address });
				}
			}
			res.redirect(303, addressesUrl(req, {}));
		},
	);

	return router;
}
