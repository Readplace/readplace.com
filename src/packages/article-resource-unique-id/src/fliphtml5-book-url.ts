const VIEWER_HOST = "online.fliphtml5.com";
const BOOK_PATH = /^\/([a-z]+)\/([a-z]+)\/?$/;

export function toFlipHtml5BookUrl(url: string): string {
	if (!URL.canParse(url)) return url;
	const viewer = new URL(url);
	if (viewer.protocol !== "https:" || viewer.host !== VIEWER_HOST) return url;
	if (viewer.username !== "" || viewer.password !== "" || viewer.search !== "") return url;
	const match = BOOK_PATH.exec(viewer.pathname);
	if (match === null) return url;
	const [, user, book] = match;
	return `https://fliphtml5.com/${user}/${book}/`;
}
