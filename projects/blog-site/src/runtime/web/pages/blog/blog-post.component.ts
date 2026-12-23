import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APPLE_ITUNES_APP_META } from "@packages/supported-clients";
import { readerTranslator } from "@packages/translations/reader-locale";
import { blogSite } from "@packages/translations/blog-site";
import { HtmxLoaded, render, renderTldrDisclosure } from "@packages/web-shell";
import type { PageBody } from "@packages/web-shell";

import { BLOG_STYLES } from "./blog.styles";
import type { BlogPost } from "./blog.posts";

const { t } = readerTranslator(blogSite);

const BLOG_POST_TEMPLATE = readFileSync(join(__dirname, "blog-post.template.html"), "utf-8");

const DOCUMENT_TITLE_MAX_LENGTH = 60;

export function blogPostDocumentTitle(title: string): string {
	const withSiteName = t("blogPost.documentTitle", { title });
	return withSiteName.length <= DOCUMENT_TITLE_MAX_LENGTH ? withSiteName : title;
}

export function BlogPostPage(params: { post: BlogPost; staticBaseUrl: string; reportLanding?: boolean }): PageBody {
	const { post, staticBaseUrl } = params;
	const shareImage = `${staticBaseUrl}/og-image-1200x630.png`;

	return {
		seo: {
			title: blogPostDocumentTitle(post.title),
			description: post.description,
			canonicalUrl: `https://readplace.com/blog/${post.slug}`,
			ogType: "article",
			robots: "index, follow",
			appleItunesApp: APPLE_ITUNES_APP_META,
			author: post.author,
			keywords: post.keywords,
			ogImage: shareImage,
			ogImageType: "image/png",
			structuredData: [
				{
					"@context": "https://schema.org",
					"@type": "BlogPosting",
					headline: post.title,
					description: post.description,
					datePublished: post.date,
					dateModified: post.lastModified,
					image: shareImage,
					author: {
						"@type": "Person",
						name: post.author,
						jobTitle: "Founder & CEO",
						url: "https://www.linkedin.com/in/fagnerbrack/",
					},
					url: `https://readplace.com/blog/${post.slug}`,
					mainEntityOfPage: {
						"@type": "WebPage",
						"@id": `https://readplace.com/blog/${post.slug}`,
					},
					publisher: {
						"@type": "Organization",
						name: "Readplace",
						url: "https://readplace.com",
					},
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
						{
							"@type": "ListItem",
							position: 3,
							name: post.title,
							item: `https://readplace.com/blog/${post.slug}`,
						},
					],
				},
			],
		},
		styles: BLOG_STYLES,
		// Only this guide visit needs the converter's same-origin load request.
		scripts: params.reportLanding ? HtmxLoaded.script : undefined,
		bodyClass: "page-blog-post",
		content: {
			html: render(BLOG_POST_TEMPLATE, {
				reportLanding: params.reportLanding,
				title: post.title,
				date: post.date,
				formattedDate: post.formattedDate,
				author: post.author,
				tldrHtml: renderTldrDisclosure({ body: post.tldr, excerpt: post.excerpt, open: false }),
				htmlContent: post.htmlContent,
			}),
			markdown: post.markdownContent,
		},
		markdownFormattedDate: post.formattedDate,
	};
}
