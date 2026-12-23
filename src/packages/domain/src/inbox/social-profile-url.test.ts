import { isSocialProfileUrl } from "./social-profile-url";

const LOGIN = "https://www.instagram.com/accounts/login/";

describe("isSocialProfileUrl", () => {
	it.each([
		"https://www.facebook.com/brand",
		"https://m.facebook.com/Brand.Name/",
		"https://facebook.com./brand?ref=email",
		"https://www.facebook.com/profile.php?id=100000000000001",
		"https://www.facebook.com/people/Brand-Name/100000000000001/",
		"https://www.facebook.com/pages/Brand-Name/100000000000001",
		"https://www.facebook.com/p/Brand-Name-100000000000001/",
		"https://www.instagram.com/brand.name/",
		"http://instagram.com/brand?igsh=token",
		`${LOGIN}?next=https%3A%2F%2Fwww.instagram.com%2Fbrand%2F`,
		"https://www.tiktok.com/@brand?_t=token",
		"https://m.tiktok.com/@brand.name/",
		"https://twitter.com/brand",
		"https://x.com/brand/",
		"https://www.linkedin.com/in/someone",
		"https://www.linkedin.com/company/brand/",
		"https://www.linkedin.com/school/college",
		"https://www.linkedin.com/showcase/product",
		"https://www.youtube.com/@brand",
		"https://m.youtube.com/channel/UCexample",
		"https://www.youtube.com/c/brand",
		"https://youtube.com/user/brand",
		"https://www.threads.net/@brand",
		"https://www.threads.com/@brand",
	])("recognises the profile %s", (url) => {
		expect(isSocialProfileUrl(url)).toBe(true);
	});

	it.each([
		"https://www.facebook.com/",
		"https://www.facebook.com/brand/posts/1",
		"https://www.facebook.com/brand/videos/1",
		"https://www.facebook.com/reel/1",
		"https://www.facebook.com/watch/?v=1",
		"https://www.facebook.com/events/1",
		"https://www.facebook.com/groups/1/posts/2",
		"https://www.facebook.com/groups/",
		"https://www.facebook.com/profile.php",
		"https://www.facebook.com/permalink.php?story_fbid=1&id=2",
		"https://www.facebook.com/sharer/sharer.php?u=https%3A%2F%2Fexample.com%2Fpost",
		"https://www.instagram.com/p/code/",
		"https://www.instagram.com/reel/code/",
		"https://www.instagram.com/brand/reel/code/",
		"https://www.instagram.com/explore/",
		LOGIN,
		`${LOGIN}?next=https%3A%2F%2Fwww.instagram.com%2Fp%2Fcode%2F`,
		`${LOGIN}?next=%2Fbrand%2F`,
		"https://www.tiktok.com/@brand/video/1",
		"https://www.tiktok.com/discover",
		"https://twitter.com/brand/status/1",
		"https://twitter.com/i/events/1",
		"https://x.com/HOME",
		"https://www.linkedin.com/posts/someone-1",
		"https://www.linkedin.com/pulse/an-article",
		"https://www.linkedin.com/feed/",
		"https://www.youtube.com/watch?v=code",
		"https://www.youtube.com/shorts/code",
		"https://www.youtube.com/@brand/videos",
		"https://www.threads.net/@brand/post/code",
		"https://example.com/brand",
		"https://facebook.com.example.org/brand",
		"https://notfacebook.com/brand",
		"facebook.com/brand",
	])("leaves %s alone", (url) => {
		expect(isSocialProfileUrl(url)).toBe(false);
	});
});
