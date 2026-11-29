import assert from "node:assert/strict";
import { drawFigure } from "./blog-figure";
import { labelTableCells } from "./blog-table-labels";
import { BlogPostPage, blogPostDocumentTitle } from "./blog-post.component";
import { initBlogPosts } from "./blog.posts";

const fortyEightCharacterTitle = "Save Articles From Your Phone and Read Them Late";
const fortyNineCharacterTitle = "Save Articles From Your Phone and Read Them Later";

describe("blogPostDocumentTitle", () => {
	it("appends the site name when the whole title fits in 60 characters", () => {
		assert.equal(fortyEightCharacterTitle.length, 48);

		const documentTitle = blogPostDocumentTitle(fortyEightCharacterTitle);

		expect(documentTitle).toBe(`${fortyEightCharacterTitle} | Readplace`);
		expect(documentTitle.length).toBe(60);
	});

	it("renders the post title alone when the site name would push it past 60 characters", () => {
		assert.equal(fortyNineCharacterTitle.length, 49);

		expect(blogPostDocumentTitle(fortyNineCharacterTitle)).toBe(fortyNineCharacterTitle);
	});
});

describe("BlogPostPage", () => {
	const [loadedPost] = initBlogPosts({ drawFigure, labelTableCells, ownHost: "readplace.com" }).getAllPosts();
	assert(loadedPost, "the blog must load at least one post");
	const post = { ...loadedPost, title: fortyEightCharacterTitle };

	const page = BlogPostPage({ post, staticBaseUrl: "https://static.readplace.test" });

	it("uses the document title for seo.title", () => {
		expect(page.seo.title).toBe(`${fortyEightCharacterTitle} | Readplace`);
	});

	it("keeps the bare post title as the BlogPosting headline", () => {
		const [blogPosting] = page.seo.structuredData ?? [];
		expect(blogPosting).toMatchObject({ "@type": "BlogPosting", headline: fortyEightCharacterTitle });
	});
});
