export const enUS = {
	embed: {
		sizeLimit: "{kilobytes} KB",
		seo: {
			title: "Readplace embed kit — a save button for your readers",
			description:
				"A copy-paste save button for bloggers and newsletter operators. Under {sizeLimit} before your link goes in, no JavaScript, no tracking.",
		},
		hero: {
			title: "A save button for your readers",
			lede: {
				before: "Under {sizeLimit} before your link goes in, no JavaScript, no tracking. Paste the snippet, replace",
				urlToken: "PAGE_URL",
				after: "with your article link, and readers can save it to Readplace in one click.",
			},
			demoHint: "Try it — the button saves this page to Readplace.",
		},
		variants: {
			title: "The 3 variants",
			urlLabel: "Your article link",
			urlPlaceholder: "https://example.com/my-article",
			updateSnippets: "Update snippets",
			invalidUrl: "Enter a full link, including https://.",
			bytes: "{size} bytes",
			a: {
				name: "Variant A — icon only",
				note: "Inline next to article titles in link lists, sidebars, comment footers.",
			},
			b: {
				name: "Variant B — icon and label",
				note: "Top or bottom of an individual article, or inside a navigation bar.",
			},
			c: {
				name: "Variant C — end-of-post card",
				note: "After the last paragraph of a long post, so readers can save it and come back to it later.",
			},
		},
		privacy: {
			title: "Privacy — quote this in your policy",
			statement:
				"The Readplace save button is a plain HTML link with a small icon image. It sets no cookies on this site and runs no JavaScript. The icon image is fetched from readplace.com as a static asset, the same way any third-party image from any domain would be. When a reader clicks the button, they navigate to readplace.com, where Readplace's privacy policy applies.",
		},
		footer: {
			ariaLabel: "Related",
			home: "readplace.com",
			contact: "Contact",
			privacyPolicy: "Privacy policy",
			developerPreview: "Developer preview",
		},
		copy: {
			button: "Copy",
			copied: "Copied",
			pressCtrlC: "Press Ctrl+C",
		},
		snippet: {
			save: "Save to Readplace",
			card: {
				title: "Save this for later",
				body: "Readplace keeps it for you to read when you have time.",
			},
		},
	},
	embedPreview: {
		seo: {
			title: "Embed preview — Readplace embed kit",
			description: "Developer tool for previewing Readplace embed variants against multiple backgrounds.",
		},
		title: "Embed preview",
		intro:
			"Each variant is rendered on 3 fixed publisher backgrounds to check contrast, borders and image fallback before a change ships. Search engines don't index this page.",
		stage: {
			white: "White (#FFFFFF)",
			surface: "Surface (#F7F8FA)",
			dark: "Dark (#1A202C)",
		},
		rowLabel: "Variant {variant}",
	},
} as const;
