import type { ReaderArticleHashId } from "@packages/domain/article";

export const MINUTES_TO_SPARE = [10, 20, 40] as const;

export type MinutesToSpare = (typeof MINUTES_TO_SPARE)[number];

export function longestWithin<
	Candidate extends { id: ReaderArticleHashId; savedAt: Date; minutes: number },
>(input: { limit: MinutesToSpare; candidates: readonly Candidate[] }): Candidate[] {
	return input.candidates
		.filter((candidate) => candidate.minutes <= input.limit)
		.sort(
			(a, b) =>
				b.minutes - a.minutes ||
				a.savedAt.getTime() - b.savedAt.getTime() ||
				a.id.value.localeCompare(b.id.value),
		);
}
