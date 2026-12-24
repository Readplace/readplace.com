import { handPicked, HAND_PICKED_SCOPE, isBuiltInReadlist } from "./built-in-readlists";
import {
	DEFAULT_READLIST_SLUG,
	pinnedReadlistSlugs,
	readerReadlists,
	type ReadlistSlug,
	DEFAULT_READLIST,
	type ReaderReadlist,
} from "@packages/domain/readlist";
import type { ReadlistFilter } from "@packages/domain/article";
import type { UserId } from "@packages/domain/user";
import type { ListReadlistDefinitions, ReadlistDefinitionData } from "@packages/provider-contracts/article-store";
import type { FindHomeReadlist, FindSessionReadlistFilter, HomeReadlistPreference } from "@packages/provider-contracts/auth";
import { SESSION_COOKIE_NAME, readCookie } from "@packages/web-session";
import { homeEntryReadlistOf, homeReadlistOf, homeReadlistTargets } from "./readlist-home";
import { type ReadlistUrlState, parseReadlistUrl } from "./readlist.url";

export interface ReadlistContext {
	definitions: Awaited<ReturnType<ListReadlistDefinitions>>;
	state: ReadlistUrlState;
	activeReadlist: ReaderReadlist;
	readlists: readonly ReaderReadlist[];
	activePurpose: string | undefined;
	pinnedReadlists: readonly ReadlistSlug[];
	home?: { slug: ReadlistSlug; entry: ReadlistSlug; targets: ReadonlyMap<ReadlistSlug, HomeReadlistPreference> };
	sourceEligibility?: { slug: ReadlistSlug; eligible: boolean };
}

const MAINLINE_READLISTS: readonly ReaderReadlist[] = [DEFAULT_READLIST];

export function readlistToFileInto(context: ReadlistContext): ReadlistSlug | undefined {
	const { slug } = context.activeReadlist;
	return isBuiltInReadlist(slug) ? undefined : slug;
}

export function mainlineReadlistContext(query: Record<string, unknown>): ReadlistContext {
	return {
		definitions: [],
		state: { ...parseReadlistUrl(query), readlist: DEFAULT_READLIST_SLUG },
		activeReadlist: DEFAULT_READLIST,
		readlists: MAINLINE_READLISTS,
		activePurpose: undefined,
		pinnedReadlists: [],
	};
}

export interface ReadlistRequest {
	query: Record<string, unknown>;
	headers: { cookie?: string; authorization?: string };
}

export function sessionIdOf(req: ReadlistRequest): string | undefined {
	if (req.headers.authorization !== undefined) return undefined;
	return readCookie(req.headers.cookie, SESSION_COOKIE_NAME);
}

function withRememberedFilter(state: ReadlistUrlState, remembered: ReadlistFilter | undefined): ReadlistUrlState {
	if (remembered === undefined) return state;
	const urlTicksChips = state.discovery !== undefined && state.discovery.time.length + state.discovery.saved.length > 0;
	if (urlTicksChips || state.managedSource) return state;
	const { managedSource, senders, time, saved } = remembered;
	return { ...state, managedSource, senders, discovery: { q: state.discovery?.q, time, saved } };
}

export function initResolveReadlistContext(deps: {
	sourcesEligible?: (userId: UserId, slug: ReadlistSlug) => Promise<boolean>;
	listReadlistDefinitions: ListReadlistDefinitions;
	findSessionReadlistFilter: FindSessionReadlistFilter;
}): (req: ReadlistRequest, userId: UserId, home?: {
	findHomeReadlist: FindHomeReadlist;
	open: boolean;
}, siren?: boolean) => Promise<ReadlistContext> {
	const rememberedFilterOf = async (req: ReadlistRequest): Promise<ReadlistFilter | undefined> => {
		const sessionId = sessionIdOf(req);
		return sessionId === undefined ? undefined : deps.findSessionReadlistFilter(sessionId);
	};
	return async (req, userId, home, siren) => {
		const [definitions, remembered, preference] = await Promise.all([
			deps.listReadlistDefinitions(userId),
			rememberedFilterOf(req),
			home?.findHomeReadlist(userId),
		]);
		const readlists = readerReadlists(definitions);
		const homeSlug = homeReadlistOf(preference, definitions);
		const { source: _source, sender: _sender, senders: _senders, ...plainQuery } = req.query;
		const namedSirenScope = siren && (req.query.scope || req.query.readlist || req.query.queue);
		const parsed = parseReadlistUrl(namedSirenScope ? plainQuery : req.query);
		const requested = withRememberedFilter({ ...parsed, readlist: (req.query.scope === "home" && req.query.readlist === undefined && req.query.queue === undefined) || (home?.open && homeSlug === preference?.slug) ? homeSlug : parsed.readlist }, req.query.source === "all" ? undefined : remembered);
		const activeReadlist = requested.readlist === HAND_PICKED_SCOPE ? handPicked() : readlists.find((readlist) => readlist.slug === requested.readlist) ?? DEFAULT_READLIST;
		const sourceEligibility = requested.managedSource && !parsed.managedSource && !siren && deps.sourcesEligible
			? { slug: activeReadlist.slug, eligible: await deps.sourcesEligible(userId, activeReadlist.slug) }
			: undefined;
		if (requested.managedSource && !parsed.managedSource && (siren || sourceEligibility?.eligible === false)) {
			delete requested.managedSource;
			delete requested.senders;
		}
		return {
			definitions,
			state: { ...requested, readlist: activeReadlist.slug },
			activeReadlist,
			readlists,
			activePurpose: readlistPurposeOf(definitions.find((definition) => definition.slug === activeReadlist.slug)),
			pinnedReadlists: pinnedReadlistSlugs(definitions),
			...(home ? { home: { slug: homeSlug, entry: homeEntryReadlistOf(preference, definitions), targets: homeReadlistTargets(homeSlug, definitions) } } : {}),
			...(sourceEligibility ? { sourceEligibility } : {}),
		};
	};
}

export function readlistPurposeOf(definition: Pick<ReadlistDefinitionData, "filing"> | undefined): string | undefined {
	return definition?.filing?.mode === "smart" ? definition.filing.purpose : undefined;
}

export function readlistKeptPurposeOf(definition: Pick<ReadlistDefinitionData, "filing">): string | undefined {
	return definition.filing?.mode === "manual" ? definition.filing.keptPurpose : undefined;
}
