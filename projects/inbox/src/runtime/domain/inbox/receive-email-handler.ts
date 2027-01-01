import assert from "node:assert";
import { type ForwardableSender, type GmailAccountEmail, type GmailMessageOrigin, parseForwardableSender } from "@packages/domain/gmail";
import {
	customEmailDeliveryMode,
	type InboxAddress,
	type InboxAddressEntry,
	InboxAddressSchema,
	type InboxAddressStore,
	type InboxEmailEntry,
	type InboxEmailStore,
	LEGACY_DELIVERY_MODE,
	MessageIdSchema,
	type NormalizedMessageId,
	normalizeMessageId,
	type ParseEmailResult,
	UNROUTED_USER_ID,
} from "@packages/domain/inbox";
import type { UserId } from "@packages/domain/user";
import type { Logger } from "@packages/logger";
import type {
	Handler,
	SQSBatchItemFailure,
	SQSBatchResponse,
	SQSEvent,
} from "aws-lambda";
import { z } from "zod";
import type { RouteGmailForwardedEmail } from "../gmail/route-gmail-forwarded-email";
import type { RecordDuplicateGmailOrigin } from "../gmail-import-completion/record-gmail-origin";
import type {
	DownloadEmailImages,
	EmailImageDownload,
} from "./download-email-images";
import type { IngestParsedEmail } from "./ingest-parsed-email";
import type { InterceptGmailConfirmation } from "./intercept-gmail-confirmation";
import type { ResumeAcceptedGmailEmail } from "./resume-accepted-gmail-email";
import type { ResolveEmailIdentity } from "./resolve-email-identity";
import type { SettleExtractedEmail } from "./settle-extracted-email";

/** The SES "Received" notification SES publishes (via the S3 action's topic) for
 * each inbound message. Only the fields the receive path needs are validated. */
const SesNotificationSchema = z.object({
	mail: z.object({ messageId: z.string().min(1) }),
	receipt: z.object({
		timestamp: z.string().min(1),
		recipients: z.array(z.string()).min(1),
		action: z.object({ objectKey: z.string().min(1) }),
	}),
});

export function initReceiveEmailHandler(deps: {
	readRawEmail: (s3Key: string) => Promise<Buffer | undefined>;
	findByAddress: InboxAddressStore["findByAddress"];
	putEmail: InboxEmailStore["putEmail"];
	parseEmail: (input: {
		raw: Buffer;
		receivedAt: string;
	}) => Promise<ParseEmailResult>;
	downloadEmailImages: DownloadEmailImages;
	resolveIdentity: ResolveEmailIdentity;
	ingest: IngestParsedEmail;
	resumeAcceptedGmailEmail: ResumeAcceptedGmailEmail;
	interceptGmailConfirmation: InterceptGmailConfirmation;
	routeGmailForwardedEmail: RouteGmailForwardedEmail;
	recordDuplicateGmailOrigin: RecordDuplicateGmailOrigin;
	settleExtractedEmail: SettleExtractedEmail;
	findConnectedGmailAccount: (userId: UserId) => Promise<GmailAccountEmail | undefined>;
	logger: Logger;
	maxEmailBytes: number;
}): Handler<SQSEvent, SQSBatchResponse> {
	const {
		readRawEmail,
		findByAddress,
		putEmail,
		parseEmail,
		downloadEmailImages,
		resolveIdentity,
		ingest,
		resumeAcceptedGmailEmail,
		interceptGmailConfirmation,
		routeGmailForwardedEmail,
		recordDuplicateGmailOrigin,
		settleExtractedEmail,
		findConnectedGmailAccount,
		logger,
	} = deps;

	const forwardedGmailOrigin = async (input: {
		userId: UserId;
		senderEmail: ForwardableSender;
		rfcMessageId: NormalizedMessageId;
	}): Promise<GmailMessageOrigin | undefined> => {
		const accountEmail = await findConnectedGmailAccount(input.userId);
		return accountEmail === undefined ? undefined : { kind: "forwarded", accountEmail, senderEmail: input.senderEmail, rfcMessageId: input.rfcMessageId };
	};

	return async (event): Promise<SQSBatchResponse> => {
		const batchItemFailures: SQSBatchItemFailure[] = [];

		for (const record of event.Records) {
			try {
				const notification = SesNotificationSchema.safeParse(
					JSON.parse(record.body),
				);
				if (!notification.success) {
					logger.error("[receive-email] malformed SES notification", {
						messageId: record.messageId,
					});
					batchItemFailures.push({ itemIdentifier: record.messageId });
					continue;
				}
				const { mail, receipt } = notification.data;
				const s3Key = receipt.action.objectKey;
				const receivedAt = receipt.timestamp;
				const sesMessageId = MessageIdSchema.parse(mail.messageId);

				const raw = await readRawEmail(s3Key);
				if (raw === undefined) {
					// The S3 write can be eventually consistent at receipt; retry.
					logger.warn("[receive-email] raw .eml not yet readable, retrying", {
						s3Key,
					});
					batchItemFailures.push({ itemIdentifier: record.messageId });
					continue;
				}

				// SES runs the catch-all rule ONCE per message and lists EVERY matching
				// recipient, so one forwarded newsletter can be addressed to several of
				// the domain's forwarding addresses at once — each gets its own row.
				// Non-forwarding `@domain` recipients (postmaster, a typo) are dropped
				// here; the raw .eml kept forever is their audit trail. Each candidate is
				// lowercased first: minted addresses are all-lowercase and the lookup is
				// exact, but an upstream MTA may preserve a differently-cased local part.
				const recipients = receipt.recipients.flatMap((candidate) => {
					const parsed = InboxAddressSchema.safeParse(candidate.toLowerCase());
					return parsed.success ? [parsed.data] : [];
				});
				if (recipients.length === 0) {
					// No forwarding recipient — an expected, recurring condition on a public
					// catch-all MX (spam, bots, bounces). The raw .eml is kept; ACK rather
					// than fail to the DLQ so genuine faults don't drown in alert noise.
					logger.warn("[receive-email] no forwarding recipient", {
						messageId: record.messageId,
					});
					continue;
				}

				// Resolve each recipient exactly once. A row is attributed to the owner
				// only when the address is actually deliverable to them; mail to a
				// disabled address (the user opted out) or an unknown address is audited
				// under the synthetic unrouted partition so it never clutters a real
				// user's list. Every branch below reuses this single partition choice.
				const resolvedRecipients: {
					recipientAddress: InboxAddress;
					resolved: InboxAddressEntry | undefined;
					userId: UserId;
				}[] = [];
				for (const recipientAddress of recipients) {
					const resolved = await findByAddress(recipientAddress);
					resolvedRecipients.push({
						recipientAddress,
						resolved,
						userId:
							resolved !== undefined && resolved.disabledAt === undefined
								? resolved.userId
								: UNROUTED_USER_ID,
					});
				}

				// A whole-message fault (oversize/unparseable) is worth paging on only when
				// it costs a real, enabled recipient their mail. Addressed ONLY to
				// unknown/disabled addresses — dictionary-guessed spam on the public
				// catch-all MX — there is no victim, so audit and ACK like the other
				// expected conditions; the immutable raw .eml stays the audit trail.
				const hasDeliverable = resolvedRecipients.some(
					({ resolved }) =>
						resolved !== undefined && resolved.disabledAt === undefined,
				);

				const auditRow = (
					recipientAddress: InboxAddress,
					userId: UserId,
				): InboxEmailEntry => ({
					userId,
					receivedAtMessageId: `${receivedAt}#${sesMessageId}`,
					messageId: sesMessageId,
					recipientAddress,
					senderEmail: "",
					subject: "",
					status: "rejected",
					receivedAt,
					rawEmailS3Key: s3Key,
					bodyS3Key: undefined,
					linkCounts: undefined,
				});

				if (raw.byteLength > deps.maxEmailBytes) {
					// Oversize is one fact about the whole message: reject every addressed
					// recipient with an audit row.
					for (const { recipientAddress, userId } of resolvedRecipients) {
						await putEmail(auditRow(recipientAddress, userId));
					}
					if (hasDeliverable) {
						// A real, enabled recipient just lost a (too-big) newsletter — page.
						logger.error("[receive-email] oversize email rejected", {
							bytes: raw.byteLength,
						});
						batchItemFailures.push({ itemIdentifier: record.messageId });
					} else {
						logger.warn(
							"[receive-email] oversize email, no deliverable recipient",
							{
								bytes: raw.byteLength,
							},
						);
					}
					continue;
				}

				const parsed = await parseEmail({ raw, receivedAt });
				if (!parsed.ok) {
					// Record an audit row per recipient. A parse failure that reaches a real,
					// enabled recipient is a parser gap worth paging on (every failure is a
					// user hitting a broken format); addressed only to unknown/disabled
					// addresses it is just malformed spam — audit and ACK.
					for (const { recipientAddress, userId } of resolvedRecipients) {
						await putEmail({
							...auditRow(recipientAddress, userId),
							status: "unparsed",
						});
					}
					if (hasDeliverable) {
						logger.error("[receive-email] unparseable email", { s3Key });
						batchItemFailures.push({ itemIdentifier: record.messageId });
					} else {
						logger.warn(
							"[receive-email] unparseable email, no deliverable recipient",
							{
								s3Key,
							},
						);
					}
					continue;
				}

				if (
					await interceptGmailConfirmation({
						email: parsed.email,
						resolvedRecipients,
					})
				) {
					continue;
				}

				const receivedAtMessageId = `${receivedAt}#${parsed.email.messageId}`;
				const sender = parseForwardableSender(parsed.email.from);
				const normalizedMessageId = normalizeMessageId(parsed.email.messageId);
				// Remote images download ONCE per message — the HTML is identical for
				// every co-addressed recipient, so per-recipient fetches would multiply
				// both the sender-visible requests and the wall time against the Lambda
				// timeout. Gated on a deliverable recipient: dictionary-guessed spam to
				// the public catch-all must not get to trigger outbound fetches.
				let imageDownload: Promise<EmailImageDownload> | undefined;
				for (const {
					recipientAddress,
					resolved,
					userId,
				} of resolvedRecipients) {
					if (resolved === undefined) {
						// Unknown address — a guessed/mistyped `in-xxxxxx@`, expected on a
						// public MX. Auditable row under the unrouted partition, then ACK so
						// it never pages the operator.
						logger.warn("[receive-email] unknown recipient", { s3Key });
						await putEmail(auditRow(recipientAddress, userId));
						continue;
					}
					if (resolved.disabledAt !== undefined) {
						// The user turned this address off but senders still have it: recurring,
						// not a fault. Audited under the unrouted partition (the owner opted
						// out — keep it out of their list), then ACK.
						logger.warn("[receive-email] disabled recipient", {
							userId: resolved.userId,
						});
						await putEmail(auditRow(recipientAddress, userId));
						continue;
					}
					const isGmail =
						resolved.purpose === "gmail-forwarding" ||
						resolved.purpose === "gmail-mapped";
					const gmailOrigin = isGmail && sender !== undefined && normalizedMessageId !== undefined
						? await forwardedGmailOrigin({ userId, senderEmail: sender, rfcMessageId: normalizedMessageId })
						: undefined;
					if (await settleExtractedEmail({ userId, receivedAtMessageId, rawEmailS3Key: s3Key, deliversGmail: isGmail, gmailOrigin })) {
						logger.info("[receive-email] already extracted", { userId });
						continue;
					}
					if (isGmail && await resumeAcceptedGmailEmail({ userId, receivedAtMessageId, rawEmailS3Key: s3Key, origin: "receive", gmailOrigin })) continue;
					const gmailDelivery =
						resolved.purpose === "gmail-forwarding" ||
						resolved.purpose === "gmail-mapped"
							? await routeGmailForwardedEmail({
									userId,
									recipientAddress,
									purpose: resolved.purpose,
									email: parsed.email,
									receivedAtMessageId,
									receivedAt,
									rawEmailS3Key: s3Key,
								})
							: undefined;
					if (isGmail && gmailDelivery === undefined) continue;
					const deliveryAddresses = gmailDelivery?.destinationAddresses ?? [recipientAddress];
					const [deliveryAddress, ...additionalAddresses] = deliveryAddresses;
					assert(deliveryAddress, "Gmail destinations are nonempty");
					let invalidDestination = false;
					for (const address of new Set(deliveryAddresses)) {
						if (address === recipientAddress) continue;
						const destination = await findByAddress(address);
						if (
							destination === undefined ||
							destination.disabledAt !== undefined ||
							destination.userId !== userId
						) {
							await putEmail(auditRow(address, UNROUTED_USER_ID));
							invalidDestination = true;
						}
					}
					if (invalidDestination) continue;
					const resolution =
						sender === undefined || normalizedMessageId === undefined
							? { proceed: true as const, receivedAtMessageId }
							: await resolveIdentity({
									userId,
									sender,
									messageId: parsed.email.messageId,
									normalizedMessageId,
									proposedReceivedAtMessageId: receivedAtMessageId,
									attempt: { origin: "receive", sesMessageId },
								});
					if (!resolution.proceed) {
						await recordDuplicateGmailOrigin({ userId, receivedAtMessageId: resolution.receivedAtMessageId, origin: gmailOrigin });
						logger.info("[receive-email] already ingested", { userId });
						continue;
					}
					imageDownload ??= downloadEmailImages({ html: parsed.email.html });
					await ingest({
						userId,
						destination: deliveryAddress,
						email: parsed.email,
						receivedAt,
						rawEmailS3Key: s3Key,
						receivedAtMessageId: resolution.receivedAtMessageId,
						imageDownload: await imageDownload,
						origin: "receive",
						routing: gmailDelivery === undefined
							? { kind: "inbox", deliveryMode: customEmailDeliveryMode(resolved) ?? LEGACY_DELIVERY_MODE }
							: {
									kind: "gmail",
									destinationAddresses: [
										deliveryAddress,
										...additionalAddresses,
									],
									deliveryMode: gmailDelivery.deliveryMode,
								},
						gmailOrigin,
					});
				}
			} catch (error) {
				logger.error("[receive-email] record failed", {
					messageId: record.messageId,
					error,
				});
				batchItemFailures.push({ itemIdentifier: record.messageId });
			}
		}

		return { batchItemFailures };
	};
}
