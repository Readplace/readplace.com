import { z } from "zod";

export const EmailDeliverySchema = z.discriminatedUnion("channel", [
	z.object({ channel: z.literal("gmail"), receivedAtMessageId: z.string() }),
	z.object({ channel: z.literal("inbox"), receivedAtMessageId: z.string(), inboxAddress: z.string() }),
]);
export type EmailDelivery = z.infer<typeof EmailDeliverySchema>;
