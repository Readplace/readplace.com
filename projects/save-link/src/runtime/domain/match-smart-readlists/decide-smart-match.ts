import type { SavedArticle } from "@packages/domain/article";
import {
	parseReadlistPurposeFields,
	type ReadlistPurposeVersion,
	readlistPurposeVersion,
} from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import type {
	ListReadlistFitOverrides,
	ReadlistDefinitionData,
	ReadlistFiling,
} from "@packages/provider-contracts/article-store";
import {
	type DecideReadlistFit,
	READLIST_FIT_EXAMPLES_MAX,
	type ReadlistFitDecision,
	type ReadlistFitResult,
} from "@packages/readlist-fit";

export type SmartDefinition = ReadlistDefinitionData & { filing: Extract<ReadlistFiling, { mode: "smart" }> };

export function isSmart(definition: ReadlistDefinitionData): definition is SmartDefinition {
	return definition.filing?.mode === "smart";
}

export type SmartMatchDecision = Pick<ReadlistFitDecision, "verdict" | "reason"> &
	Pick<ReadlistFitResult, "engine" | "model" | "usage"> & { purposeVersion: ReadlistPurposeVersion };

export function initDecideSmartMatch(deps: {
	listReadlistFitOverrides: ListReadlistFitOverrides;
	decideReadlistFit: DecideReadlistFit;
}): (params: { userId: UserId; definition: SmartDefinition; article: SavedArticle }) => Promise<SmartMatchDecision> {
	return async ({ userId, definition, article }) => {
		const purpose = definition.filing.purpose;
		const purposeVersion = readlistPurposeVersion(purpose);
		const overrides = await deps.listReadlistFitOverrides({ userId, readlist: definition.slug });
		const provenance = article.provenance ?? { kind: "web" };
		const result = await deps.decideReadlistFit({
			purpose: { ...parseReadlistPurposeFields(purpose), version: purposeVersion },
			examples: overrides
				.slice(0, READLIST_FIT_EXAMPLES_MAX)
				.map((override) => ({ text: override.anchorText, host: override.host, verdict: override.readerVerdict })),
			candidates: [
				{ id: "0000", url: article.url, text: [article.metadata.title, article.metadata.excerpt].join("\n") },
			],
			...(provenance.kind === "email"
				? { context: { subject: article.metadata.title, senderEmail: provenance.senderEmail } }
				: {}),
		});
		const decision = result.decisions.find(({ id }) => id === "0000");
		return {
			verdict: decision?.verdict ?? "unsure",
			reason: decision?.reason ?? "The model returned no decision.",
			purposeVersion,
			engine: result.engine,
			model: result.model,
			usage: result.usage,
		};
	};
}
