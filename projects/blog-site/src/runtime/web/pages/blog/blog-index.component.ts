import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APPLE_ITUNES_APP_META } from "@packages/supported-clients";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { blogSite } from "@packages/translations/blog-site";
import { render, withInternalTracking } from "@packages/web-shell";
import type { PageBody } from "@packages/web-shell";

import { BLOG_STYLES } from "./blog.styles";
import type { BlogPost } from "./blog.posts";

const { t } = translator(blogSite, DEFAULT_LOCALE);

const BLOG_INDEX_TEMPLATE = readFileSync(join(__dirname, "blog-index.template.html"), "utf-8");

export function BlogIndexPage(params: { posts: BlogPost[] }): PageBody {
	return {
		seo: {
			title: t("blogIndex.documentTitle"),
			description: t("blogIndex.metaDescription"),
			canonicalUrl: "https://readplace.com/blog",
			ogType: "website",
			robots: "index, follow",
			appleItunesApp: APPLE_ITUNES_APP_META,
			structuredData: [
				{
					"@context": "https://schema.org",
					"@type": "Blog",
					name: t("blogIndex.structuredData.name"),
					url: "https://readplace.com/blog",
					description: t("blogIndex.metaDescription"),
					publisher: {
						"@type": "Organization",
						name: "Readplace",
						url: "https://readplace.com",
					},
					blogPost: params.posts.map((post) => ({
						"@type": "BlogPosting",
						headline: post.title,
						description: post.description,
						datePublished: post.date,
						url: `https://readplace.com/blog/${post.slug}`,
						author: { "@type": "Person", name: post.author, jobTitle: "Founder & CEO" },
					})),
				},
				{
					"@context": "https://schema.org",
					"@type": "BreadcrumbList",
					itemListElement: [
						{
							"@type": "ListItem",
							position: 1,
							name: t("blogIndex.structuredData.breadcrumb.home"),
							item: "https://readplace.com/",
						},
						{
							"@type": "ListItem",
							position: 2,
							name: t("blogIndex.structuredData.breadcrumb.blog"),
							item: "https://readplace.com/blog",
						},
					],
				},
			],
		},
		styles: BLOG_STYLES,
		bodyClass: "page-blog",
		content: {
			html: render(BLOG_INDEX_TEMPLATE, {
				posts: params.posts.map((post) => ({
					...post,
					href: withInternalTracking(`/blog/${post.slug}`, {
						source: "blog-index",
						content: post.slug,
					}),
				})),
			}),
		},
	};
}
