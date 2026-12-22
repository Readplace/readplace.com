import "../zod-config";
import * as z from "zod";

const UploadJobBaseSchema = z.object({
	id: z.string(),
	url: z.string(),
	title: z.string().optional(),
	pickGesture: z.string().optional(),
	attempts: z.number().int().nonnegative(),
	nextAttemptAt: z.number().int(),
	createdAt: z.number().int(),
});

const UploadJobSchema = z.discriminatedUnion("state", [
	UploadJobBaseSchema.extend({
		state: z.literal("capturing"),
		tabId: z.number().optional(),
	}),
	UploadJobBaseSchema.extend({
		state: z.literal("ready"),
		mediaType: z.string(),
		trigger: z.enum(["manual", "automatic"]).optional(),
	}),
]);

export type UploadJob = z.infer<typeof UploadJobSchema>;

export function parseUploadJobs(raw: unknown): UploadJob[] {
	const stored = z.array(z.unknown()).safeParse(raw);
	if (!stored.success) return [];
	return stored.data.flatMap((entry) => {
		const job = UploadJobSchema.safeParse(entry);
		return job.success ? [job.data] : [];
	});
}
