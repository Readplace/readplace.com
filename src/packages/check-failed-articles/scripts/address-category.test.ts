import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addressCategory } from "./address-category";

type Case = { address: string; landed?: string; expected: ReturnType<typeof addressCategory>; label: string };

function runCases(cases: readonly Case[]): void {
	for (const { address, landed, expected, label } of cases) {
		it(`${expected ?? "no category"}: ${label} — ${address}`, () => {
			assert.equal(addressCategory({ submitted: address, landed }), expected);
		});
	}
}

describe("addressCategory — homepage", () => {
	runCases([
		{ address: "https://site.test/", expected: "homepage", label: "root path over https" },
		{ address: "http://site.test/", expected: "homepage", label: "root path over http" },
		{ address: "https://site.test", expected: "homepage", label: "host with no trailing slash" },
		{ address: "site.test/", expected: "homepage", label: "stored key with no scheme" },
		{ address: "site.test", expected: "homepage", label: "bare host with no scheme" },
		{ address: "https://site.test/?utm_source=letter&utm_medium=email", expected: "homepage", label: "only campaign tags in the query" },
		{ address: "https://site.test/#pricing", expected: "homepage", label: "fragment with no slash" },
		{ address: "https://site.test/?ref=letter", expected: undefined, label: "query name that is not a campaign tag" },
		{ address: "https://site.test/?p=123", expected: undefined, label: "post id in the query" },
		{ address: "https://site.test/?utm_source=letter&id=7", expected: undefined, label: "campaign tag beside another query name" },
		{ address: "https://site.test/?utm_source2=letter", expected: undefined, label: "query name that only starts like a campaign tag" },
		{ address: "https://site.test/#posts/some-article", expected: undefined, label: "fragment that holds a route" },
		{ address: "https://site.test/#/posts/some-article", expected: undefined, label: "fragment route with a leading slash" },
		{ address: "https://site.test/index.html", expected: undefined, label: "named file at the root" },
		{ address: "https://site.test/posts/some-article", expected: undefined, label: "article path" },
	]);
});

describe("addressCategory — subscribe, sign-in or sign-up page", () => {
	runCases([
		{ address: "https://site.test/subscribe", expected: "subscribe-or-sign-in-page", label: "subscribe" },
		{ address: "https://site.test/subscribe/", expected: "subscribe-or-sign-in-page", label: "subscribe with a trailing slash" },
		{ address: "https://site.test/account/login/", expected: "subscribe-or-sign-in-page", label: "login as a later segment" },
		{ address: "https://site.test/Sign-In", expected: "subscribe-or-sign-in-page", label: "sign-in in mixed case" },
		{ address: "https://site.test/signin", expected: "subscribe-or-sign-in-page", label: "signin" },
		{ address: "https://site.test/signup", expected: "subscribe-or-sign-in-page", label: "signup" },
		{ address: "https://site.test/sign-up", expected: "subscribe-or-sign-in-page", label: "sign-up" },
		{ address: "https://site.test/register", expected: "subscribe-or-sign-in-page", label: "register" },
		{ address: "https://site.test/subscribe/offers/annual", expected: "subscribe-or-sign-in-page", label: "segments after subscribe" },
		{ address: "https://site.test/subscribe?utm_source=letter", expected: "subscribe-or-sign-in-page", label: "campaign tag in the query" },
		{ address: "https://site.test/login?next=dashboard", expected: "subscribe-or-sign-in-page", label: "return parameter that holds no path" },
		{ address: "https://site.test/login?page=/a", expected: "subscribe-or-sign-in-page", label: "path in a parameter that is not a return parameter" },
		{ address: "https://site.test/login?next=/posts/some-article", expected: undefined, label: "next carries a path" },
		{ address: "https://site.test/login?RETURN_TO=/posts/some-article", expected: undefined, label: "return_to in upper case carries a path" },
		{ address: "https://site.test/login?returnto=/a", expected: undefined, label: "returnto carries a path" },
		{ address: "https://site.test/login?dest=/a", expected: undefined, label: "dest carries a path" },
		{ address: "https://site.test/login?redirect=/a", expected: undefined, label: "redirect carries a path" },
		{ address: "https://site.test/login?ru=/a", expected: undefined, label: "ru carries a path" },
		{ address: "https://site.test/signin?continue=https://other.test/posts/some-article", expected: undefined, label: "any parameter carries a web address" },
		{ address: "https://site.test/signin?continue=https%3A%2F%2Fother.test%2Fposts%2Fsome-article", expected: undefined, label: "carried web address percent-encoded" },
		{ address: "https://site.test/login?u=http://other.test/posts/some-article", expected: undefined, label: "carried web address over http" },
		{ address: "https://site.test/subscribe?dest=https:/other.test/posts/some-article", expected: undefined, label: "carried web address written with one slash" },
		{ address: "https://site.test/subscribers", expected: undefined, label: "longer word that starts with subscribe" },
		{ address: "https://site.test/unsubscribe", expected: undefined, label: "longer word that ends with subscribe" },
		{ address: "https://site.test/posts/login-flows-explained", expected: undefined, label: "login inside an article slug" },
		{ address: "https://site.test/posts?topic=login", expected: undefined, label: "login only in the query" },
		{ address: "https://register.site.test/posts/some-article", expected: undefined, label: "register only in the host" },
	]);
});

describe("addressCategory — refused address", () => {
	runCases([
		{ address: "https://localhost/posts/some-article", expected: "refused-address", label: "loopback host" },
		{ address: "http://printer.local/status", expected: "refused-address", label: "local-network name" },
		{ address: "https://192.168.1.20/posts/some-article", expected: "refused-address", label: "private-network address" },
		{ address: "https://intranet/posts/some-article", expected: "refused-address", label: "host with no dot" },
		{ address: "https://www.site..test/posts/some-article", expected: "refused-address", label: "host with an empty label" },
		{ address: "chrome://settings", expected: "refused-address", label: "browser scheme" },
		{ address: "about:home", expected: "refused-address", label: "scheme with no slashes" },
		{ address: "nhttps://site.test/posts/some-article", expected: "refused-address", label: "mistyped scheme" },
		{ address: "nhttps:/site.test/posts/some-article", expected: "refused-address", label: "mistyped scheme with one slash" },
		{ address: "https://%zz/", expected: "refused-address", label: "host that does not parse" },
		{ address: "", expected: "refused-address", label: "empty string" },
	]);
});

describe("addressCategory — addresses that are in no category", () => {
	runCases([
		{ address: "site.test:8080/posts/some-article", expected: undefined, label: "stored key with a port and no scheme" },
		{ address: "site.test/click?u=https://other.test/posts/some-article", expected: undefined, label: "stored key with a scheme later in the query" },
		{ address: "legacy.test/posts/some-article", expected: undefined, label: "stored key of an older row" },
		{ address: "https://uploads.readplace.invalid/some-upload.pdf", expected: undefined, label: "uploaded file" },
		{ address: "email://inbox/reader-1/2026-12-01T00%3A00%3A00.000Z%23message-1", expected: undefined, label: "newsletter issue" },
		{ address: "email://inbox/reader-1/%E0%A4%A", expected: undefined, label: "newsletter issue with broken percent-encoding" },
	]);
});

describe("addressCategory — signed storage link", () => {
	runCases([
		{ address: "https://files.site.test/report.pdf?X-Amz-Signature=abc&X-Amz-Expires=300", expected: "signed-storage-link", label: "S3 version 4 signature and expiry" },
		{ address: "https://files.site.test/report.pdf?AWSAccessKeyId=key&Signature=abc&Expires=1785058010", expected: "signed-storage-link", label: "S3 version 2 key, signature and expiry" },
		{ address: "https://files.site.test/report.pdf?Expires=1785058010&Signature=abc&Key-Pair-Id=key", expected: "signed-storage-link", label: "CloudFront key pair, signature and expiry" },
		{ address: "https://bucket.files.test/books/preview.pdf?AWSAccessKeyId=EXAMPLEKEYID&Expires=1785058010&Signature=q%2BxYz%3D", expected: "signed-storage-link", label: "S3 version 2 with the expiry before the signature" },
		{ address: "https://bucket.files.test/books/preview.pdf?Signature=q%2BxYz%3D&x-amz-security-token=token%3D%3D&Expires=1785058292&AWSAccessKeyId=EXAMPLEKEYID", expected: "signed-storage-link", label: "S3 version 2 in another order with a session token" },
		{ address: "https://bucket.files.test/doc.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=300&X-Amz-Signature=deadbeef", expected: "signed-storage-link", label: "S3 version 4 with the expiry before the signature" },
		{ address: "https://cdn.files.test/papers/paper.pdf?Expires=1500000000&Signature=abc&Key-Pair-Id=EXAMPLEPAIRID", expected: "signed-storage-link", label: "CloudFront link on another host" },
		{ address: "https://files.site.test/report.pdf?X-Amz-Signature=abc", expected: undefined, label: "signature with no expiry" },
		{ address: "https://files.site.test/report.pdf?X-Amz-Expires=300", expected: undefined, label: "version 4 expiry with no signature" },
		{ address: "https://files.site.test/report.pdf?X-Amz-Signature=abc&X-Amz-Expires=session", expected: undefined, label: "version 4 expiry that is not a number" },
		{ address: "https://files.site.test/report.pdf#?X-Amz-Signature=abc&X-Amz-Expires=300", expected: undefined, label: "signed query placed in the fragment" },
		{ address: "https://files.site.test/article?Expires=123&Signature=abc", expected: undefined, label: "expiry and signature with no key" },
		{ address: "https://files.site.test/article?AWSAccessKeyId=key&Expires=123", expected: undefined, label: "key and expiry with no signature" },
		{ address: "https://files.site.test/article?myAWSAccessKeyId=a&theSignature=b&preExpires=1", expected: undefined, label: "parameter names that only end like the signed ones" },
		{ address: "https://files.site.test/article?AWSAccessKeyId=a&Signature=b&Expires=session", expected: undefined, label: "expiry that is not a number" },
		{ address: "https://files.site.test/page#?AWSAccessKeyId=a&Signature=b&Expires=1", expected: undefined, label: "version 2 query placed in the fragment" },
		{ address: "https://files.site.test/report.pdf?Key-Pair-Id=key&Expires=1785058010", expected: undefined, label: "CloudFront key pair and expiry with no signature" },
		{ address: "https://files.site.test/report.pdf?Key-Pair-Id=key&Signature=abc", expected: undefined, label: "CloudFront key pair and signature with no expiry" },
		{ address: "https://files.site.test/report.pdf?Key-Pair-Id=key&Signature=abc&Expires=session", expected: undefined, label: "CloudFront expiry that is not a number" },
		{ address: "https://files.site.test/report.pdf?Key-Pair-Id=key&Expires=1785058010#&Signature=abc", expected: undefined, label: "CloudFront signature placed in the fragment" },
	]);
});

describe("addressCategory — precedence", () => {
	runCases([
		{ address: "https://localhost/", expected: "refused-address", label: "refused host at its root path" },
		{ address: "https://localhost/report.pdf?X-Amz-Signature=abc&X-Amz-Expires=300", expected: "refused-address", label: "refused host with a signed query" },
		{ address: "https://site.test/?X-Amz-Signature=abc&X-Amz-Expires=300", expected: "signed-storage-link", label: "signed query at the root path" },
	]);
});

const LINK = "https://click.letter.test/abc";

describe("addressCategory — homepage with a newsletter click id", () => {
	runCases([
		{ address: "https://site.test/?_bhlid=abc", expected: "homepage", label: "newsletter click id" },
		{ address: "https://site.test/?embedding_publication_id=abc&utm_source=letter", expected: "homepage", label: "embedding publication id beside a campaign tag" },
		{ address: "https://site.test/?_bhlid=abc&p=123", expected: undefined, label: "click id beside a post id" },
		{ address: "https://site.test/?my_bhlid=abc", expected: undefined, label: "name that only ends like the click id" },
		{ address: "https://site.test/?_bhlid=abc#posts/some-article", expected: undefined, label: "click id with a fragment route" },
		{ address: "https://site.test/posts/some-article?_bhlid=abc", expected: undefined, label: "click id on an article" },
		{ address: LINK, landed: "https://site.test/?_bhlid=abc", expected: undefined, label: "link that landed on a homepage" },
	]);
});

describe("addressCategory — profile address", () => {
	runCases([
		{ address: "https://site.test/@someone", expected: "profile-address", label: "name after an at sign on any site" },
		{ address: "https://site.test/@some.one_1/", expected: "profile-address", label: "name with a dot, an underscore, a digit and a trailing slash" },
		{ address: "https://site.test/@SomeOne", expected: "profile-address", label: "name in mixed case" },
		{ address: "https://site.test/@someone#about", expected: "profile-address", label: "name with a plain fragment" },
		{ address: "https://site.test/@someone/some-article", expected: undefined, label: "article under a name" },
		{ address: "https://site.test/posts/@someone", expected: undefined, label: "name as a later segment" },
		{ address: "https://site.test/@team-some-article", expected: undefined, label: "article title after the at sign" },
		{ address: "https://site.test/@33.86,151.21,12z", expected: undefined, label: "map position after the at sign" },
		{ address: "https://site.test/@some%2Fone", expected: undefined, label: "encoded slash in the name" },
		{ address: "https://site.test/@someone#/posts/1", expected: undefined, label: "name with a fragment route" },
		{ address: LINK, landed: "https://www.site.test/@someone", expected: "profile-address", label: "link that landed on a name" },
		{ address: LINK, landed: "https://www.site.test/@someone/some-article", expected: undefined, label: "link that landed on an article" },
		{ address: LINK, landed: "https://site.test/@team-some-article", expected: undefined, label: "link that landed on an article title" },
		{ address: LINK, expected: undefined, label: "link with no landed address" },
		{ address: "https://m.site.test/posts/some-article", landed: "https://www.site.test/@someone", expected: undefined, label: "post its own host sent to a name" },
		{ address: "https://letters.site.test/posts/some-article", landed: "https://site.test/@someone", expected: "profile-address", label: "post on another host of the site that landed on a name" },
	]);
});

describe("addressCategory — account page", () => {
	runCases([
		{ address: "https://www.facebook.com/some.shop", expected: "account-page", label: "Facebook name" },
		{ address: "https://m.facebook.com/some.shop?ref=letter", expected: "account-page", label: "Facebook name on the mobile host" },
		{ address: "https://www.facebook.com/someshop?mibextid=abc&utm_source=letter", expected: "account-page", label: "query names that only end or start like a post's" },
		{ address: "https://www.facebook.com/shop1000001", expected: "account-page", label: "Facebook name with letters and digits" },
		{ address: "https://www.instagram.com/someshop/", expected: "account-page", label: "Instagram name" },
		{ address: "https://www.instagram.com/watchmaker", expected: "account-page", label: "name that only starts like a site page" },
		{ address: "https://pinterest.com/someshop", expected: "account-page", label: "Pinterest name" },
		{ address: "https://au.pinterest.com/someshop/", expected: "account-page", label: "Pinterest name on a country host" },
		{ address: LINK, landed: "https://www.facebook.com/someshop", expected: "account-page", label: "link that landed on a Facebook name" },
		{ address: "https://www.facebook.com/someshop/posts/1", expected: undefined, label: "Facebook post" },
		{ address: "https://www.facebook.com/someshop/posts/1", landed: "https://facebook.com/someshop", expected: undefined, label: "Facebook post its own host sent to the account" },
		{ address: "https://www.instagram.com/p/some-post/", expected: undefined, label: "Instagram post" },
		{ address: "https://www.facebook.com/1000001_2000002", expected: undefined, label: "Facebook post number" },
		{ address: "https://www.facebook.com/1000001", expected: undefined, label: "Facebook number with no letter" },
		{ address: "https://www.facebook.com/watch/", expected: undefined, label: "Facebook page that is not an account" },
		{ address: "https://www.facebook.com/story.php", expected: undefined, label: "server file" },
		{ address: "https://www.facebook.com/someshop?story_fbid=1", expected: undefined, label: "post named in the query" },
		{ address: "https://www.facebook.com/someshop?fbid=1", expected: undefined, label: "photo named in the query" },
		{ address: "https://www.facebook.com/someshop#!/photo.php?fbid=1", expected: undefined, label: "post named in a fragment route" },
		{ address: "https://business.facebook.com/someshop", expected: undefined, label: "another Facebook product" },
		{ address: "https://business.pinterest.com/somereport/", expected: undefined, label: "another Pinterest product" },
		{ address: "https://notpinterest.com/someshop", expected: undefined, label: "host that only ends like Pinterest" },
		{ address: "https://help.instagram.com/some-topic", expected: undefined, label: "another Instagram product" },
		{ address: "https://facebook.com.site.test/someshop", expected: undefined, label: "host that only starts like Facebook" },
		{ address: "https://site.test/someshop", expected: undefined, label: "one name on another site" },
	]);
});

describe("addressCategory — Substack list", () => {
	runCases([
		{ address: "https://someletter.substack.com/t/some-tag", expected: "substack-list", label: "tag" },
		{ address: "https://someletter.substack.com/s/some-section/", expected: "substack-list", label: "section" },
		{ address: "https://someletter.substack.com/p/some-article", expected: undefined, label: "post" },
		{ address: "https://someletter.substack.com/t/some-tag/some-article", expected: undefined, label: "deeper path" },
		{ address: "https://substack.com/s/some-section", expected: undefined, label: "no newsletter name in the host" },
		{ address: "https://site.test/s/some-article", expected: undefined, label: "same path on another site" },
		{ address: "https://site.test/x/someletter.substack.com/t/some-tag", expected: undefined, label: "tag address inside another site's path" },
		{ address: LINK, landed: "https://someletter.substack.com/t/some-tag", expected: undefined, label: "link that landed on a tag" },
	]);
});

describe("addressCategory — private conversation", () => {
	runCases([
		{ address: "https://chatgpt.com/c/some-id", expected: "private-conversation", label: "ChatGPT conversation" },
		{ address: "https://chatgpt.com/share/some-id", expected: undefined, label: "shared ChatGPT conversation" },
		{ address: "https://chatgpt.com/c/", expected: undefined, label: "ChatGPT path with no id" },
		{ address: "https://t.me/c/100/5", expected: "private-conversation", label: "Telegram private message" },
		{ address: "https://telegram.me/c/100", expected: "private-conversation", label: "Telegram older host" },
		{ address: "https://t.me/somechannel/5", expected: undefined, label: "Telegram public message" },
		{ address: "https://t.me/c/somechannel", expected: undefined, label: "Telegram path with no number" },
		{ address: "https://site.test/c/100", expected: undefined, label: "same path on another site" },
		{ address: "https://notchatgpt.com/c/some-id", expected: undefined, label: "host that only ends like ChatGPT" },
		{ address: LINK, landed: "https://chatgpt.com/c/some-id", expected: undefined, label: "link that landed on a conversation" },
	]);
});

describe("addressCategory — landed address beside another category", () => {
	runCases([
		{ address: "https://localhost/a", landed: "https://site.test/@someone", expected: "refused-address", label: "refused address that landed on a name" },
		{ address: LINK, landed: "https://site.test/login", expected: undefined, label: "link that landed on a sign-in page" },
		{ address: "email://inbox/reader-1/issue-1", landed: "https://site.test/@someone", expected: undefined, label: "newsletter issue shown at a name" },
	]);
});
