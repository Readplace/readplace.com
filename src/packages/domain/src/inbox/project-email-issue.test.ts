import { projectEmailIssueHtml } from "./project-email-issue";

const POST = "https://garden.substack.com/p/pruning";
const TITLE_HREF = `${POST}?utm_source=post-email-title&utm_campaign=email-post-title`;
const PODCAST_HREF = `${POST}?utm_source=podcast-email&utm_campaign=email-play-on-substack`;
const SUBSCRIBE_HREF = "https://garden.substack.com/subscribe?utm_campaign=email-subscribe";
const BANNER_HREF = `${POST}?utm_campaign=email-half-post`;
const PROFILE_HREF = "https://substack.com/@robin";
const UNSUBSCRIBE_HREF = "https://garden.substack.com/action/disable_email?token=t";
const SIGNUP_HREF = "https://substack.com/signup?utm_content=footer";

const LINK_ATTRIBUTES = 'target="_blank" rel="noopener noreferrer"';
const PADDING = "͏ ­​".repeat(12);
const IMAGE = '<img src="https://images.example/a.png" width="600" height="300">';
const PROSE = "<p>Roses need a clean cut above the bud.</p>";

function link(target: { href: string; content: string }): string {
	return `<a href="${target.href}" ${LINK_ATTRIBUTES}>${target.content}</a>`;
}

function table(...cells: string[]): string {
	return `<table><tbody><tr>${cells.map((cell) => `<td>${cell}</td>`).join("")}</tr></tbody></table>`;
}

function action(campaign: string): string {
	return link({ href: `${POST}?utm_campaign=${campaign}`, content: campaign });
}

const TITLE = `<h1>${link({ href: TITLE_HREF, content: "Pruning roses" })}</h1>`;
const AUTHOR = link({ href: PROFILE_HREF, content: "Robin Field" });
const DATE_LINK = link({ href: TITLE_HREF, content: "Nov 18" });
const AVATAR = link({
	href: PROFILE_HREF,
	content: '<img src="https://images.example/robin.png" width="36" height="36">',
});
const LISTEN = link({ href: PODCAST_HREF, content: "Listen now" });
const PODCAST_CARD = table(
	link({ href: PODCAST_HREF, content: "Garden Notes" }),
	link({ href: PODCAST_HREF, content: "0:00" }),
	link({ href: PODCAST_HREF, content: "41:07" }),
	LISTEN,
);
const ACTION_BAR = table(
	action("email-reaction"),
	action("email-half-magic-comments"),
	action("email-share"),
);
const FOOTER = `<p>© 2026 Garden Notes ${link({ href: UNSUBSCRIBE_HREF, content: "Unsubscribe" })}</p>`;
const SIGNUP = link({ href: SIGNUP_HREF, content: IMAGE });

interface Projection {
	name: string;
	html: string;
	projected: string;
}

function unchanged(name: string, html: string): Projection {
	return { name, html, projected: html };
}

const READ_PREHEADER = "How to cut a rose so that it flowers twice in one season";
const PREHEADER = `<div>${READ_PREHEADER}</div>`;
const PADDED = `<div>${PADDING}</div>`;

function tweet(avatar: string): string {
	return link({
		href: "https://x.com/robin/status/1",
		content: table(avatar, "Robin @robin", "Roses are out."),
	});
}

const preparation: Projection[] = [
	{
		name: "collapses a padding run inside text and keeps the words round it",
		html: `<p>Cut low.${PADDING}Cut often.</p>`,
		projected: "<p>Cut low. Cut often.</p>",
	},
	{
		name: "removes a top-level block that holds only padding",
		html: `<div>${PADDING}</div>${PROSE}`,
		projected: PROSE,
	},
	unchanged("keeps a run shorter than 20 characters", `<p>Cut low.${"​".repeat(19)}Cut often.</p>`),
	unchanged("keeps a long run with few invisible characters", `<p>Cut${" ".repeat(20)}${"​".repeat(9)}often.</p>`),
	unchanged("keeps a textless block that holds an image", `<div>${IMAGE}</div>${PROSE}`),
	unchanged("keeps a textless block that holds a table", `<div>${table("")}</div>${PROSE}`),
	unchanged("keeps a textless top-level paragraph", `<p></p>${PROSE}`),
	{
		name: "removes a div that holds only spaces",
		html: `<blockquote><div>  </div>${PROSE}</blockquote>`,
		projected: `<blockquote>${PROSE}</blockquote>`,
	},
	unchanged("keeps a spaces-only div that holds an element", `<blockquote><div> <br> </div>${PROSE}</blockquote>`),
	unchanged("keeps a div with no text at all", `<blockquote><div></div>${PROSE}</blockquote>`),
	{
		name: "removes three src-less 1x1 pixels and the wrappers they leave empty",
		html: `${PROSE}${'<div><span><img alt="" width="1" height="1"></span></div>'.repeat(2)}<p>End.<img alt="" width="3" height="3"></p>`,
		projected: `${PROSE}<p>End.</p>`,
	},
	unchanged("keeps a wrapper that still holds an image after a pixel goes", `<p>${IMAGE}</p>`),
	{
		name: "stops removing empty wrappers at one that holds an image",
		html: `<p>${IMAGE}<span><img width="1" height="1"></span></p>`,
		projected: `<p>${IMAGE}</p>`,
	},
	...[
		'<img alt="" width="4" height="4">',
		'<img alt="" width="1" height="20">',
		'<img alt="" width="20" height="1">',
		'<img alt="" width="0" height="0">',
		'<img alt="">',
		'<img alt="A red rose" width="550" height="300">',
		'<img src="https://images.example/dot.png" width="1" height="1">',
	].map((image) => unchanged(`keeps ${image}`, `${PROSE}${image}`)),
];

const leakedTitle: Projection[] = [
	{
		name: "removes leading text that equals a heading, and that heading",
		html: `<!-- top --> Pruning roses <div><h1>Pruning  roses</h1></div>${PROSE}`,
		projected: `<!-- top -->${PROSE}`,
	},
	{
		name: "keeps the subtitle heading when only the leaked title goes",
		html: `Pruning roses<h1>Pruning roses</h1><h3>A short guide</h3>${PROSE}`,
		projected: `<h3>A short guide</h3>${PROSE}`,
	},
	{
		name: "keeps a date-only table after a leaked title in a non-Substack email",
		html: `Pruning roses<h1>Pruning roses</h1>${table("Nov 18")}${PROSE}`,
		projected: `${table("Nov 18")}${PROSE}`,
	},
	{
		name: "inlines a profile byline without linking its date when no title link names the post",
		html: `Pruning roses<h1>Pruning roses</h1>${table(AUTHOR, "Nov 18")}${PROSE}`,
		projected: `<p>${AUTHOR} Nov 18</p>${PROSE}`,
	},
	unchanged("keeps leading text that a heading only contains", `Pruning<h1>Pruning roses</h1>${PROSE}`),
	unchanged("keeps matching text that follows an element", `<p>Hello.</p>Pruning roses<h1>Pruning roses</h1>`),
	unchanged("keeps an email with no headings and leading text", `Hello,<br>${PROSE}`),
];

const preheaders: Projection[] = [
	{
		name: "removes a preheader that a later block equals",
		html: `${PREHEADER}${PADDED}${table(`<p>${READ_PREHEADER}</p>`)}`,
		projected: table(`<p>${READ_PREHEADER}</p>`),
	},
	{
		name: "removes a short preheader that a later block equals",
		html: `<div>Cut roses twice a year</div>${PADDED}<p>Cut roses twice a year</p>`,
		projected: "<p>Cut roses twice a year</p>",
	},
	{
		name: "removes a preheader that a later block starts with",
		html: `<div>${PREHEADER}${PADDED}</div><p>${READ_PREHEADER}, and then rests.</p>`,
		projected: `<p>${READ_PREHEADER}, and then rests.</p>`,
	},
	{
		name: "removes a preheader that a later block ends with, whatever the case and final stop",
		html: `${PREHEADER}${PADDED}<p>In this issue: ${READ_PREHEADER.toLowerCase()}...</p>`,
		projected: `<p>In this issue: ${READ_PREHEADER.toLowerCase()}...</p>`,
	},
	{
		name: "keeps a preheader that no later block repeats",
		html: `${PREHEADER}${PADDED}${PROSE}`,
		projected: `${PREHEADER}${PROSE}`,
	},
	{
		name: "keeps a short preheader that a later block only starts with",
		html: `<div>Cut roses twice a year</div>${PADDED}<p>Cut roses twice a year at most.</p>`,
		projected: "<div>Cut roses twice a year</div><p>Cut roses twice a year at most.</p>",
	},
	{
		name: "keeps a first block under 20 characters",
		html: `<div>Roses</div>${PADDED}<p>Roses</p>`,
		projected: "<div>Roses</div><p>Roses</p>",
	},
	{
		name: "keeps a repeated first block that holds a link",
		html: `<div>${link({ href: "https://garden.example/", content: READ_PREHEADER })}</div>${PADDED}<p>${READ_PREHEADER}</p>`,
		projected: `<div>${link({ href: "https://garden.example/", content: READ_PREHEADER })}</div><p>${READ_PREHEADER}</p>`,
	},
	{
		name: "keeps a repeated first block whose padding run starts more than 400 characters later",
		html: `${PREHEADER}<p>${"Roses. ".repeat(70)}</p>${PADDED}<p>${READ_PREHEADER}</p>`,
		projected: `${PREHEADER}<p>${"Roses. ".repeat(70)}</p><p>${READ_PREHEADER}</p>`,
	},
	{
		name: "keeps a repeated first block when the padding run comes before it",
		html: `Hello.${PADDING}${PREHEADER}<p>${READ_PREHEADER}</p>`,
		projected: `Hello. ${PREHEADER}<p>${READ_PREHEADER}</p>`,
	},
	{
		name: "removes a first block once when it is both a padded preheader and an earlier rule's wrapper",
		html: `<div>${PADDING}<img width="1" height="1"></div>${PROSE}`,
		projected: PROSE,
	},
	unchanged("keeps an opening line the author repeats with no padding run", `${PREHEADER}${PROSE}${PREHEADER}`),
];

const substackHeaders: Projection[] = [
	{
		name: "removes the title, leads with the subtitle and inlines the byline with a date link",
		html: `${TITLE}<h3>A <em>short</em> guide</h3>${table(AVATAR, `<div>${AUTHOR}</div><div>Nov 18</div>`)}${PROSE}`,
		projected: `<p>A <em>short</em> guide</p><p>${AUTHOR} ${DATE_LINK}</p>${PROSE}`,
	},
	{
		name: "reads the title through a redirect link",
		html: `<h1>${link({
			href: `https://substack.com/redirect/2/${Buffer.from(
				JSON.stringify({ e: `${POST}?utm_campaign=email-post-title` }),
			).toString("base64url")}.signature`,
			content: "Pruning roses",
		})}</h1>${PROSE}`,
		projected: PROSE,
	},
	{
		name: "removes a title that nothing follows",
		html: `<div>${PROSE}</div><div>${TITLE}</div>`,
		projected: `<div>${PROSE}</div>`,
	},
	{
		name: "keeps only href, target and rel on the date link it clones",
		html: `<h1><a class="title" href="${TITLE_HREF}" style="color:red" target="_blank" data-id="7" rel="noopener noreferrer">Pruning roses</a></h1>${table(AUTHOR, "Kas 27, 2026")}${PROSE}`,
		projected: `<p>${AUTHOR} ${link({ href: TITLE_HREF, content: "Kas 27, 2026" })}</p>${PROSE}`,
	},
	{
		name: "keeps a date the sender linked",
		html: `${TITLE}${table(AUTHOR, link({ href: "https://garden.example/", content: "Nov 18" }))}${PROSE}`,
		projected: `<p>${AUTHOR} ${link({ href: "https://garden.example/", content: "Nov 18" })}</p>${PROSE}`,
	},
	{
		name: "links the date of a byline that holds only a date",
		html: `${TITLE}<h3>A short guide</h3>${table("Nov 18")}${PROSE}`,
		projected: `<p>A short guide</p><p>${DATE_LINK}</p>${PROSE}`,
	},
	{
		name: "keeps a date-only table that holds a rule",
		html: `${TITLE}${table("Nov 18<hr>")}${PROSE}`,
		projected: `${table("Nov 18<hr>")}${PROSE}`,
	},
	{
		name: "keeps a table of prose after the title",
		html: `${TITLE}${table("Guest post by Robin")}${PROSE}`,
		projected: `${table("Guest post by Robin")}${PROSE}`,
	},
	{
		name: "keeps a byline with text outside its leaf parts",
		html: `${TITLE}${table(`<span>Written by</span><div>${AUTHOR}</div>`, "Nov 18")}${PROSE}`,
		projected: `${table(`<span>Written by</span><div>${AUTHOR}</div>`, "Nov 18")}${PROSE}`,
	},
	...[
		"<hr>",
		'<img src="https://images.example/robin.png" width="36" height="36">',
		'<a><img src="https://images.example/robin.png" width="36" height="36"></a>',
		link({
			href: "https://garden.example/@robin",
			content: '<img src="https://images.example/robin.png" width="36" height="36">',
		}),
		link({ href: PROFILE_HREF, content: '<img src="https://images.example/robin.png" width="65">' }),
		link({ href: PROFILE_HREF, content: '<img src="https://images.example/robin.png">' }),
	].map((media) => ({
		name: `keeps a byline that holds ${media}`,
		html: `${TITLE}${table(media, AUTHOR)}${PROSE}`,
		projected: `${table(media, AUTHOR)}${PROSE}`,
	})),
	{
		name: "removes the forward lines and the banner above the title",
		html: `<div>Forwarded this? ${link({ href: SUBSCRIBE_HREF, content: "Subscribe" })} or ${link({ href: SUBSCRIBE_HREF, content: "join" })}</div>${link({ href: BANNER_HREF, content: IMAGE })}${TITLE}${PROSE}`,
		projected: PROSE,
	},
	{
		name: "keeps a longer line that links to subscribe above the title",
		html: `<div>Housekeeping: there is no issue next week while we move the greenhouse. ${link({ href: SUBSCRIBE_HREF, content: "Subscribe" })}</div>${TITLE}${PROSE}`,
		projected: `<div>Housekeeping: there is no issue next week while we move the greenhouse. ${link({ href: SUBSCRIBE_HREF, content: "Subscribe" })}</div>${PROSE}`,
	},
	{
		name: "keeps a personal forward line and a subscribe link outside a block",
		html: `<p>Thought of you, see ${link({ href: "https://garden.example/", content: "this" })}.</p>${link({ href: SUBSCRIBE_HREF, content: "Subscribe" })}${TITLE}${PROSE}`,
		projected: `<p>Thought of you, see ${link({ href: "https://garden.example/", content: "this" })}.</p>${link({ href: SUBSCRIBE_HREF, content: "Subscribe" })}${PROSE}`,
	},
	{
		name: "keeps a captioned or imageless half-post link above the title",
		html: `${link({ href: BANNER_HREF, content: `${IMAGE}Rose beds` })}${link({ href: BANNER_HREF, content: "<span></span>" })}${TITLE}${PROSE}`,
		projected: `${link({ href: BANNER_HREF, content: `${IMAGE}Rose beds` })}${link({ href: BANNER_HREF, content: "<span></span>" })}${PROSE}`,
	},
	{
		name: "keeps a subscribe line and a half-post image below the title",
		html: `${TITLE}${PROSE}<p>${link({ href: SUBSCRIBE_HREF, content: "Subscribe" })}</p>${link({ href: BANNER_HREF, content: IMAGE })}`,
		projected: `${PROSE}<p>${link({ href: SUBSCRIBE_HREF, content: "Subscribe" })}</p>${link({ href: BANNER_HREF, content: IMAGE })}`,
	},
	{
		name: "removes a title that shares a short block with the forward line",
		html: `<div>${link({ href: SUBSCRIBE_HREF, content: "Subscribe" })}${TITLE}</div>${PROSE}`,
		projected: PROSE,
	},
];

const substackChrome: Projection[] = [
	{
		name: "moves the listen link and duration of a card above the title below the byline",
		html: `${link({ href: PODCAST_HREF, content: PODCAST_CARD })}${TITLE}${table(AUTHOR, "Nov 18")}${PROSE}`,
		projected: `<p>${AUTHOR} ${DATE_LINK}</p><p>${LISTEN} 41:07</p>${PROSE}`,
	},
	{
		name: "leaves the listen line above the body when the byline is kept",
		html: `${PODCAST_CARD}${TITLE}${table(AUTHOR, "<hr>")}${PROSE}`,
		projected: `<p>${LISTEN} 41:07</p>${table(AUTHOR, "<hr>")}${PROSE}`,
	},
	{
		name: "replaces nested podcast cards below the title in place and removes the repeated one",
		html: `${TITLE}${PROSE}${table(PODCAST_CARD)}<div>${PODCAST_CARD}</div><p>End.</p>`,
		projected: `${PROSE}<p>${LISTEN} 41:07</p><p>End.</p>`,
	},
	{
		name: "keeps only href, target and rel on the listen link it clones",
		html: `${TITLE}${PROSE}${table(`<a style="color:white" href="${PODCAST_HREF}" target="_blank" class="button" rel="noopener noreferrer"><span>Listen now</span></a>`)}`,
		projected: `${PROSE}<p>${LISTEN}</p>`,
	},
	{
		name: "replaces a card with only a duration by the duration",
		html: `${TITLE}${PROSE}${table(link({ href: PODCAST_HREF, content: "1:26:37" }))}`,
		projected: `${PROSE}<p> 1:26:37</p>`,
	},
	{
		name: "keeps the content beside a card inside a podcast link",
		html: `${TITLE}${link({ href: PODCAST_HREF, content: `${PODCAST_CARD}${IMAGE}` })}${PROSE}`,
		projected: `${link({ href: PODCAST_HREF, content: `<p>${LISTEN} 41:07</p>${IMAGE}` })}${PROSE}`,
	},
	{
		name: "keeps an ordinary link round a podcast card",
		html: `${TITLE}${link({ href: "https://garden.example/", content: PODCAST_CARD })}${PROSE}`,
		projected: `${link({ href: "https://garden.example/", content: `<p>${LISTEN} 41:07</p>` })}${PROSE}`,
	},
	{
		name: "keeps a podcast table with another link, and one with a long text",
		html: `${TITLE}${PROSE}${table(LISTEN, link({ href: "https://garden.example/", content: "Shop" }))}${table(LISTEN, "Roses. ".repeat(20))}`,
		projected: `${PROSE}${table(LISTEN, link({ href: "https://garden.example/", content: "Shop" }))}${table(LISTEN, "Roses. ".repeat(20))}`,
	},
	{
		name: "removes nested action bars of every action kind",
		html: `${TITLE}${PROSE}${table(ACTION_BAR)}${table(
			action("email-restack-comment"),
			link({ href: "https://open.substack.com/pub/garden?redirect=app-store", content: "App" }),
			link({ href: `${POST}?utm_content=share`, content: "Share" }),
			link({ href: `${POST}?utm_content=comment`, content: "Comment" }),
			action("email-read-in-app"),
		)}`,
		projected: PROSE,
	},
	{
		name: "keeps one share button, a bar with another link, the sentence beside a bar, and a READ IN APP line",
		html: `${TITLE}${PROSE}${table(action("email-share"))}${table(action("email-share"), action("email-reaction"), AUTHOR)}${table(ACTION_BAR, "The roses in this photo were cut on a cold morning.")}<p>${action("email-read-in-app")}</p>`,
		projected: `${PROSE}${table(action("email-share"))}${table(action("email-share"), action("email-reaction"), AUTHOR)}${table("The roses in this photo were cut on a cold morning.")}<p>${action("email-read-in-app")}</p>`,
	},
	{
		name: "removes the footer and the textless signup link after it",
		html: `${TITLE}${PROSE}<div>${FOOTER}<p>${SIGNUP}</p></div>`,
		projected: PROSE,
	},
	{
		name: "removes a footer below a byline and a listen line",
		html: `${TITLE}${table(AUTHOR, "Nov 18")}${PODCAST_CARD}${PROSE}${FOOTER}`,
		projected: `<p>${AUTHOR} ${DATE_LINK}</p><p>${LISTEN} 41:07</p>${PROSE}`,
	},
	{
		name: "keeps a worded signup link and a signup link before the footer",
		html: `${TITLE}${PROSE}${SIGNUP}${FOOTER}<span>${link({ href: SIGNUP_HREF, content: "Start" })}</span>`,
		projected: `${PROSE}${SIGNUP}<span>${link({ href: SIGNUP_HREF, content: "Start" })}</span>`,
	},
	{
		name: "keeps a footer that text follows",
		html: `${TITLE}${PROSE}${FOOTER}<p>P.S. Water them first.</p>`,
		projected: `${PROSE}${FOOTER}<p>P.S. Water them first.</p>`,
	},
	...[
		`<div>© 2026 ${link({ href: UNSUBSCRIBE_HREF, content: "Unsubscribe" })}</div>`,
		`<p>${link({ href: UNSUBSCRIBE_HREF, content: "Unsubscribe" })}</p>`,
		`<p>© 2026 ${"Roses. ".repeat(21)}${link({ href: UNSUBSCRIBE_HREF, content: "Unsubscribe" })}</p>`,
		`<p>© 2026 ${link({ href: "https://garden.example/unsubscribe", content: "Unsubscribe" })}</p>`,
	].map((footer) => ({
		name: `keeps the footer ${footer}`,
		html: `${TITLE}${PROSE}${footer}${SIGNUP}`,
		projected: `${PROSE}${footer}${SIGNUP}`,
	})),
	{
		name: "keeps a src-less video image and its link",
		html: `${TITLE}${PROSE}<div>${link({ href: "https://video.example/watch?v=rose", content: '<img alt="" width="550" height="310">' })}</div>`,
		projected: `${PROSE}<div>${link({ href: "https://video.example/watch?v=rose", content: '<img alt="" width="550" height="310">' })}</div>`,
	},
];

const tweets: Projection[] = [
	{
		name: "quotes a tweet and removes its avatars",
		html: tweet(
			'<img alt="X avatar for @robin" src="https://images.example/robin.png" width="40" height="40">',
		),
		projected: `<blockquote>${link({
			href: "https://x.com/robin/status/1",
			content:
				"<table><tbody><tr><td>Robin @robin</td><td>Roses are out.</td></tr></tbody></table>",
		})}</blockquote>`,
	},
	{
		name: "quotes the outermost link once",
		html: `<a href="https://x.com/outer">${tweet('<img alt="X avatar for @robin" width="40">')}</a>`,
		projected: `<blockquote><a href="https://x.com/outer">${link({
			href: "https://x.com/robin/status/1",
			content:
				"<table><tbody><tr><td>Robin @robin</td><td>Roses are out.</td></tr></tbody></table>",
		})}</a></blockquote>`,
	},
	unchanged(
		"keeps a tweet whose avatar is wider than 64",
		tweet('<img alt="X avatar for @robin" width="65" height="65">'),
	),
	unchanged("keeps a linked table with another image", tweet(IMAGE)),
];

const header = `${TITLE}<h3>A short guide</h3>${table(AVATAR, AUTHOR, "Nov 18")}`;
const chrome = `${PODCAST_CARD}${ACTION_BAR}${FOOTER}${SIGNUP}`;

const outsideSubstack: Projection[] = [
	unchanged("leaves an email with two title links alone", `${header}${PROSE}${header}${chrome}`),
	unchanged(
		"leaves an email whose title link is outside an h1 alone",
		`<h2>${link({ href: TITLE_HREF, content: "Pruning roses" })}</h2>${chrome}`,
	),
	unchanged(
		"leaves a non-Substack email with lookalike chrome alone",
		`<div>${link({ href: SUBSCRIBE_HREF, content: "Subscribe" })}</div><h1>${link({ href: "https://garden.example/p/pruning", content: "Pruning roses" })}</h1><h3>A short guide</h3>${table(AVATAR, AUTHOR, "Nov 18")}${chrome}`,
	),
	unchanged(
		"leaves a title link with a relative address alone",
		`<h1>${link({ href: "/p/pruning?utm_source=post-email-title", content: "Pruning roses" })}</h1>${PROSE}`,
	),
	unchanged("leaves an empty body alone", ""),
];

const projections = [
	...preparation,
	...leakedTitle,
	...preheaders,
	...substackHeaders,
	...substackChrome,
	...tweets,
	...outsideSubstack,
];

describe("projectEmailIssueHtml", () => {
	it.each(projections)("$name", ({ html, projected }) => {
		expect(projectEmailIssueHtml(html)).toBe(projected);
	});

	it.each(projections)("returns the identical string on a second pass: $name", ({ html }) => {
		const once = projectEmailIssueHtml(html);

		expect(projectEmailIssueHtml(once)).toBe(once);
	});
});
