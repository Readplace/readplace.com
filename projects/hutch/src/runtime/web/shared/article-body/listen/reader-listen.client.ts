import { visibleText } from "../reader-slot/visible-text";
import { hasSpokenBlocks, type SpokenBlock, spokenBlocks } from "./spoken-blocks";

export const LISTEN_MESSAGE_EVENT = "readplace:listen-message";

interface ListenRequest {
	type: "listen";
	articleId: string;
	title: string;
	siteName: string;
	pageLabel?: string;
	start: number;
	blocks: string[];
}

type ListenMessage = { type: "listenAvailable" } | ListenRequest;

interface ReaderListenDeps {
	document: Document;
	send: (message: ListenMessage) => void;
	bottomOf: (node: Node) => number;
}

const LISTEN_OFFERED_EVENT = "readplace-listen-offered";
const HOST_ATTRIBUTE = "data-reader-listen-host";
const ROW_SELECTOR = "[data-reader-listen]";
const CONTENT_SELECTOR = ".article-body__content";
const TITLE_SELECTOR = "#reader-article-title";
const TOOLBAR_SELECTOR = ".article-body__toolbar";
const MENU_TOGGLE_SELECTOR = "#reader-article-menu";
const SITE_SELECTOR = ".article-body__site";
const PAGER_POSITION_SELECTOR = ".article-body__section-pager-position";
const BOOK_PAGE_SELECTOR = "[data-book-page]";
const PLAYER_AUDIO_SELECTOR = "[data-player-audio]";

function assert(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(message);
}

function isElement(target: unknown): target is Element {
	return typeof Reflect.get(Object(target), "closest") === "function";
}

export function initReaderListen(deps: ReaderListenDeps): void {
	const { document } = deps;
	let asked = false;
	let offered = false;

	const required = (selector: string): HTMLElement => {
		const element = document.querySelector<HTMLElement>(selector);
		assert(element, `a reader page that shows an article holds ${selector}`);
		return element;
	};

	const titleText = (): string => visibleText(String(required(TITLE_SELECTOR).textContent));

	const canBeRead = (): boolean => {
		if (document.querySelector(PLAYER_AUDIO_SELECTOR)) return false;
		const content = document.querySelector(CONTENT_SELECTOR);
		return content !== null && hasSpokenBlocks(content, titleText());
	};

	const showRow = (): void => {
		document.documentElement.toggleAttribute(HOST_ATTRIBUTE, canBeRead());
	};

	const askOnce = (): void => {
		if (asked || !canBeRead()) return;
		asked = true;
		deps.send({ type: "listenAvailable" });
	};

	const isBelow = (toolbarBottom: number) => (block: SpokenBlock): boolean => {
		const lastNode = block.nodes.at(-1);
		assert(lastNode, "a spoken block holds the text node its words came from");
		return deps.bottomOf(lastNode) > toolbarBottom;
	};

	const startOf = (blocks: readonly SpokenBlock[]): number => {
		const toolbarBottom = required(TOOLBAR_SELECTOR).getBoundingClientRect().bottom;
		if (required(TITLE_SELECTOR).getBoundingClientRect().bottom > toolbarBottom) return 0;
		return 1 + blocks.findIndex(isBelow(toolbarBottom));
	};

	const pageLabelOf = (content: Element): { pageLabel?: string } => {
		const position = document.querySelector(PAGER_POSITION_SELECTOR);
		if (!position || content.querySelectorAll(BOOK_PAGE_SELECTOR).length > 1) return {};
		return { pageLabel: visibleText(String(position.textContent)) };
	};

	document.addEventListener(LISTEN_OFFERED_EVENT, () => {
		offered = true;
		showRow();
	});

	document.body.addEventListener("htmx:afterSettle", () => {
		askOnce();
		if (offered) showRow();
	});

	document.addEventListener("click", (event) => {
		const row = isElement(event.target) ? event.target.closest(ROW_SELECTOR) : null;
		if (!row) return;
		const articleId = row.getAttribute("data-article-id");
		const menu = row.closest("details");
		assert(articleId, "the Listen row names its article");
		assert(menu, "the Listen row sits in the article's menu");
		menu.open = false;
		required(MENU_TOGGLE_SELECTOR).focus({ preventScroll: true });
		const title = titleText();
		const content = required(CONTENT_SELECTOR);
		const blocks = spokenBlocks(content, title);
		deps.send({
			type: "listen",
			articleId,
			title,
			siteName: document.querySelector(SITE_SELECTOR)?.getAttribute("title") ?? "",
			...pageLabelOf(content),
			start: startOf(blocks),
			blocks: [title, ...blocks.map((block) => block.text)],
		});
	});

	askOnce();
}
