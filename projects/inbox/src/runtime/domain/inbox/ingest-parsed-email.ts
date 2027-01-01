import assert from "node:assert";
import type { GmailMessageOrigin } from "@packages/domain/gmail";
import {
	type EmailImportCompletionStore,
	type InboxAddress,
	InboxAddressSchema,
	type InboxEmailEntry,
	type InboxEmailStore,
	type ParsedEmail,
} from "@packages/domain/inbox";
import type { UserId } from "@packages/domain/user";
import {
	type EmailReceivedDetail,
	EmailReceivedEvent,
} from "@packages/infra-components";
import type { PublishEvent } from "@packages/infra-components/runtime";
import type { Logger } from "@packages/logger";
import { acceptedEmailRouting } from "./accepted-email-routing";
import type { EmailImageDownload } from "./download-email-images";
import type { StoreEmailBody } from "./store-email-body";

type ReportImageOverflow = (overflow: {
	userId: UserId;
	receivedAtMessageId: string;
	rawEmailS3Key: string;
	imagesOverCap: number;
}) => Promise<void>;

export type IngestParsedEmail = (input: {
	userId: UserId;
	destination: InboxAddress;
	email: ParsedEmail;
	receivedAt: string;
	rawEmailS3Key: string;
	receivedAtMessageId: string;
	imageDownload: EmailImageDownload;
	origin: EmailReceivedDetail["origin"];
	routing: EmailReceivedDetail["routing"];
	gmailOrigin: GmailMessageOrigin | undefined;
}) => Promise<"stored" | "duplicate" | "unparsed">;

export function initIngestParsedEmail(deps: {
	storeBody: StoreEmailBody;
	reportImageOverflow: ReportImageOverflow;
	putEmail: InboxEmailStore["putEmail"];
	getEmail: InboxEmailStore["getEmail"];
	addGmailOrigins: EmailImportCompletionStore["addGmailOrigins"];
	publishEvent: PublishEvent;
	logger: Logger;
}): IngestParsedEmail {
	const {
		storeBody,
		reportImageOverflow,
		putEmail,
		getEmail,
		addGmailOrigins,
		publishEvent,
		logger,
	} = deps;

	return async ({
		userId,
		destination,
		email,
		receivedAt,
		rawEmailS3Key,
		receivedAtMessageId,
		imageDownload,
		origin,
		routing,
		gmailOrigin,
	}) => {
		const routingSnapshot: Pick<
			InboxEmailEntry,
			"gmailDestinationAddresses" | "gmailDeliveryMode" | "customEmailDeliveryMode"
		> =
			routing.kind === "gmail"
				? {
						gmailDestinationAddresses: [
							InboxAddressSchema.parse(routing.destinationAddresses[0]),
							...routing.destinationAddresses
								.slice(1)
								.map((address) => InboxAddressSchema.parse(address)),
						],
						gmailDeliveryMode: routing.deliveryMode,
					}
				: { customEmailDeliveryMode: routing.deliveryMode };
		const row = {
			userId,
			receivedAtMessageId,
			messageId: email.messageId,
			recipientAddress: destination,
			senderEmail: email.from,
			subject: email.subject,
			receivedAt,
			rawEmailS3Key,
			linkCounts: undefined,
			...routingSnapshot,
		};
		const bodyS3Key = await storeBody({
			userId,
			receivedAtMessageId,
			html: email.html,
			inlineImages: email.inlineImages,
			downloadedImages: imageDownload.images,
		});
		if (bodyS3Key === undefined) {
			await putEmail({ ...row, status: "unparsed", bodyS3Key: undefined });
			logger.warn("[ingest-parsed-email] empty body after sanitize", {
				receivedAtMessageId,
			});
			return "unparsed";
		}
		if (imageDownload.imagesOverCap > 0) {
			await reportImageOverflow({
				userId,
				receivedAtMessageId,
				rawEmailS3Key,
				imagesOverCap: imageDownload.imagesOverCap,
			});
		}
		const outcome = await putEmail({ ...row, status: "received", bodyS3Key });
		const accepted =
			outcome === "stored"
				? row
				: await getEmail({ userId, receivedAtMessageId });
		assert(accepted, "duplicate accepted email row is present");
		await addGmailOrigins({ userId, receivedAtMessageId, origins: gmailOrigin === undefined ? [] : [gmailOrigin] });
		await publishEvent(EmailReceivedEvent, {
			userId,
			receivedAtMessageId,
			recipientAddress: accepted.recipientAddress,
			origin,
			routing: acceptedEmailRouting({ accepted, proposed: routing }),
		});
		logger.info("[ingest-parsed-email] stored", {
			receivedAtMessageId,
			outcome,
			origin,
		});
		return outcome;
	};
}
