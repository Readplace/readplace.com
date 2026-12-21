import assert from "node:assert";
import type { CandidateId } from "@packages/article-state-types";
import {
	type Highlight,
	type HighlightId,
	HighlightIdSchema,
	highlightOnPage,
	joinNotesNewestFirst,
} from "@packages/domain/article";
import {
	cutRange,
	describeRange,
	HIGHLIGHT_MAX_EXACT_LENGTH,
	mergeRanges,
} from "@packages/domain/article/highlight";
import type { UserId } from "@packages/domain/user";
import type {
	CreateHighlight,
	CreateHighlightOutcome,
	ListArticleHighlights,
	UpdateHighlightNote,
} from "@packages/provider-contracts/highlights";

export type CreateReaderHighlightOutcome =
	| CreateHighlightOutcome
	| { status: "unchanged" | "noted"; highlight: Highlight }
	| { status: "passage-changed" }
	| { status: "notes-too-long" };

export type SaveAttempt =
	| { kind: "untracked" }
	| { kind: "gesture"; attemptId: HighlightId }
	| { kind: "recovery"; attemptId: HighlightId };

export type CreateReaderHighlight = (params: {
	text: string;
	contentHash: string;
	candidateId?: CandidateId;
	userId: UserId;
	url: string;
	exact: string;
	start: number;
	end: number;
	note?: string;
	attempt: SaveAttempt;
}) => Promise<CreateReaderHighlightOutcome>;

function joinedNotes(params: { note?: string; rows: readonly Highlight[] }) {
	const newestFirst = [...params.rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
	return joinNotesNewestFirst([params.note, ...newestFirst.map((row) => row.note)]);
}

interface AnchoredRow {
	start: number;
	end: number;
	row: Highlight;
}

function attemptIdOf(attempt: SaveAttempt): HighlightId | undefined {
	return attempt.kind === "untracked" ? undefined : attempt.attemptId;
}

function coveringRow(input: { text: string; start: number; end: number; anchored: readonly AnchoredRow[] }) {
	const covering = input.anchored
		.filter((place) => place.start < input.end && place.end > input.start)
		.sort((a, b) => a.start - b.start);
	if (covering.length === 0) return undefined;
	for (let index = input.start; index < input.end; index += 1) {
		if (/\s/.test(input.text[index])) continue;
		if (!covering.some((place) => place.start <= index && index < place.end)) return undefined;
	}
	return covering[0].row;
}

export function initCreateReaderHighlight(deps: {
	listArticleHighlights: ListArticleHighlights;
	createHighlight: CreateHighlight;
	updateHighlightNote: UpdateHighlightNote;
	newHighlightId: () => string;
	now: () => Date;
}): CreateReaderHighlight {
	return async (params) => {
		const { text, contentHash, candidateId, userId, url } = params;
		if (params.exact === "" || text.slice(params.start, params.end) !== params.exact) {
			return { status: "passage-changed" };
		}

		const attemptId = attemptIdOf(params.attempt);
		const savedByAttempt = (rows: readonly Highlight[]) => rows.find((row) => row.highlightId === attemptId);

		const rows = await deps.listArticleHighlights({ userId, url });
		const earlier = savedByAttempt(rows);
		if (earlier !== undefined) return { status: "unchanged", highlight: earlier };
		const anchored = rows.flatMap((row): AnchoredRow[] => {
			const place = highlightOnPage({ text, contentHash, highlight: row });
			return place === undefined ? [] : [{ start: place.start, end: place.end, row }];
		});
		if (params.attempt.kind === "recovery" && params.note === undefined) {
			const covered = coveringRow({ text, start: params.start, end: params.end, anchored });
			if (covered !== undefined) return { status: "unchanged", highlight: covered };
		}
		const { merged, parts, covering } = mergeRanges({
			range: { start: params.start, end: params.end },
			existing: anchored,
			maxLength: HIGHLIGHT_MAX_EXACT_LENGTH,
			canMerge: (candidates) =>
				joinedNotes({ note: params.note, rows: candidates.map(({ row }) => row) }).ok,
		});
		const now = deps.now();

		if (parts.length === 0) {
			const last = covering[covering.length - 1].row;
			if (params.note === undefined) return { status: "unchanged", highlight: last };
			const joined = joinedNotes({ note: params.note, rows: [last] });
			if (!joined.ok) return { status: "notes-too-long" };
			const { updated } = await deps.updateHighlightNote({
				userId,
				url,
				highlightId: last.highlightId,
				note: joined.note,
				updatedAt: now,
			});
			if (!updated) return { status: "cancelled" };
			return { status: "noted", highlight: { ...last, note: joined.note, updatedAt: now } };
		}

		const joined = joinedNotes({ note: params.note, rows: merged.map(({ row }) => row) });
		assert(joined.ok, "mergeRanges merges only rows whose notes join within the cap");
		const pieces = parts.flatMap((part) => cutRange({ text, range: part, maxLength: HIGHLIGHT_MAX_EXACT_LENGTH }));
		const highlights = pieces.map((piece, index): Highlight => {
			const described = describeRange({ text, start: piece.start, end: piece.end });
			const note = index === pieces.length - 1 ? joined.note : undefined;
			return {
				...described,
				highlightId:
					index === 0 && attemptId !== undefined ? attemptId : HighlightIdSchema.parse(deps.newHighlightId()),
				highlightOf: url,
				anchoredContentHash: contentHash,
				...(candidateId === undefined ? {} : { anchoredCandidateId: candidateId, createdOnCandidateId: candidateId }),
				anchorState: "anchored",
				orderKey: described.start,
				createdAt: now,
				updatedAt: now,
				anchorRevision: 0,
				...(note === undefined ? {} : { note }),
			};
		});
		const outcome = await deps.createHighlight({
			userId,
			highlights,
			replacedIds: merged.map(({ row }) => row.highlightId),
		});
		if (outcome.status !== "cancelled" || attemptId === undefined) return outcome;
		const landed = savedByAttempt(await deps.listArticleHighlights({ userId, url }));
		return landed === undefined ? outcome : { status: "unchanged", highlight: landed };
	};
}
