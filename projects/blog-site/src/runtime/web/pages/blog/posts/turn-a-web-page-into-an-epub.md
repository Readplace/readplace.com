---
title: "How to turn a web page into an EPUB: 6 ways compared"
description: "6 ways to turn a web page into an EPUB, 3 of them run on the same 3 pages: what each needs installed, what it costs, and where it loses images or text."
excerpt: "3 converters ran on the same 3 pages. None kept a NASA article's 22 figures."
tldr: "Pasting the link into a tool that pulls out the article and writes the file is the quickest way to get a web page onto an e-reader. Readplace makes one such tool, and this page compares it with EpubPress, dotEPUB, percollate, Calibre and Push to Kindle on what each needs installed, what it costs, and where it fails. Readplace, percollate and Calibre ran on the same 3 public pages: all 3 finished, the 2 article extractors cut the opening section of an MDN guide, and none of the files held a NASA article's 22 figures. Readplace can bind up to 10 links into one book. EpubPress takes up to 50."
slug: "turn-a-web-page-into-an-epub"
date: "2026-11-29"
lastModified: "2026-12-25"
author: "Fayner Brack"
keywords: "how to turn a web page into an epub, save webpage as epub, convert webpage to epub, turn website into epub, how to make epub file from website, webpage to epub tool, EpubPress, dotEPUB, percollate, Calibre html to epub, Push to Kindle"
---

The quickest route from a web page to an EPUB is a tool that takes the link, pulls the article out of the page, and writes the file. Readplace's converter works that way: [paste a link and download the EPUB](/article-to-epub), with no account and no extension. For a book of up to 10 articles, [paste the links one per line](/article-to-epub#several-links). Calibre can work offline from a saved copy.

This comparison is published by Readplace, which makes the first tool on the list.

## 5 questions for each method

The checklist below was written for this page, and every method gets the same 5 questions.

**Install** is what has to be on the machine before the first file. A web page needs nothing. A command-line tool needs Node.js, and a desktop converter needs the app.

**Cost** is what the method charges and where it caps use. For a batch, the cap per book can matter more than the price.

**Images** asks whether the pictures end up inside the file. An e-reader on a plane has no network, so an image left as a link to the web shows as an empty box.

**Length** asks whether a long page arrives whole, from its first section to its last.

**Failure** is where the method gives up. Every tool here has such a point.

## The quick way: paste a link

Readplace builds the EPUB from its reader copy of the article, the same text its reader shows. The file opens on a title page with the article's title, its site and its excerpt, and the TL;DR follows when it has been written.

Images go into the file rather than staying as links. All images in one file share a budget of at most 3.5 MB, and the budget shrinks as the text grows, so a long article leaves less room for pictures. An image past the budget is left out.

With several links, the book opens on a contents page. Each article gets a chapter in the order you pasted the links.

A page behind a login has no reader text, so it has no EPUB either. The download itself is a public address, `/view/` followed by the article's address and `?format=epub`, which is how a shared link downloads without an account.

## The 6 methods side by side

| Method | Needs installed | Cost and caps | Images | Long pages | Where it fails | Tested here |
|---|---|---|---|---|---|---|
| **Readplace** | Nothing, it runs on a web page | Free, no signup, up to 10 links per book, with a daily limit on new links | In the file, up to 3.5 MB shared by all images | Whole on Wikipedia, but the MDN guide lost its opening section | No file for a page behind a login | Yes |
| **EpubPress** | Chrome or Firefox extension | Free, no signup, a spare-time project | Up to 30 per book, each 1 MB or less | Up to 50 articles in one book | A book over 10 MB doesn't go by email | No |
| **dotEPUB** | Bookmarklet, or an extension for Chrome, Firefox, Edge or Safari for Mac | No price, asks for donations | Optional, and dropped in immersive mode | Not stated | Its site is dated August 31, 2021 | No |
| **percollate** | Node.js 14.17.0 or later, then the npm package | No account | External images bundled into the EPUB | Whole on Wikipedia, but the MDN guide lost its opening section. Several pages into one book by default | Needs a terminal | Yes, 4.3.0 |
| **Calibre** | The Calibre app, and the page saved as HTML first | Not checked for this page | Whatever the saved copy holds | The whole saved file, menus included | Takes a saved file, not a link | Yes, 7.6.0 |
| **Push to Kindle** | Nothing to start | Free for 10 articles a month, Premium $2.99 a month paid yearly or $4.99 paid monthly, no card or account to start | Not stated | Not stated | Kobo isn't on its list of destinations | No |

The tests ran on 2026-11-29 with one article per file. The Readplace book limit was checked on 2026-12-23. Prices and caps for the other tools come from their own pages on the original test date, and Push to Kindle's prices were checked again on 2026-12-25.

## In the browser: EpubPress and dotEPUB

[EpubPress](/view/epub.press/) is a Chrome and Firefox extension that turns the tabs you select into a single book, with Safari listed as coming "in the future". It writes EPUB or MOBI, needs no signup, and can email the finished book. The limits sit in its FAQ: 50 articles per book, no more than 30 images, each image 1 MB or less, and 10 MB for email delivery. The page carries no date, and its FAQ describes it as a free tool built in spare time.

EpubPress works directly from the tabs you select. The HTML of the selected tabs goes to its server to be built into the book, which its privacy section states.

[dotEPUB](/view/dotepub.com/) is a bookmarklet, with extensions for Chrome, Firefox, Edge and Safari for Mac. It writes EPUB or MOBI and asks for donations rather than a price. Its immersive mode removes links, doesn't offer to keep images, and leaves no mark where they were. The footer is dated August 31, 2021, so check that the extension still installs before counting on it.

Neither extension ran in this test, so both rows come from their own pages. [WebToEpub](/view/github.com/dteviot/WebToEpub) has a third extension, but its readme says it was removed from the Chrome extension store, and it is built for web novels, so it isn't covered here.

## From the command line: percollate

[percollate](/view/github.com/danburzo/percollate) is a command-line tool that installs from npm and needs Node.js 14.17.0 or later. It writes PDF, EPUB, HTML and Markdown.

```bash
npm install -g percollate
percollate epub https://example.com/page-1 https://example.com/page-2 --title="Weekend reading"
```

Several addresses go into one file by default, with a cover and a table of contents. The `--individual` flag splits them into one file each. For EPUB, it fetches the external images and bundles them with each article's HTML.

## On the desktop: Calibre

[Calibre's conversion pipeline](/view/manual.calibre-ebook.com/conversion.html) turns the input into XHTML first and then writes the output format. The manual describes HTML files and ZIP archives as input, not a web address. So the page has to be saved to disk first, and the EPUB holds whatever that saved copy holds.

That gives full control. The conversion runs from files on disk, Calibre remembers the settings used for each book, and lets the HTML be edited before conversion. The command-line converter that ships with it, `ebook-convert page.html page.epub`, did the test runs below.

It also means Calibre doesn't pick out the article. A page saved as HTML brings its menus and footer into the book.

## Straight to a reader: Push to Kindle

[Push to Kindle](/view/www.pushtokindle.com/) sends an article into a reading library instead of handing back a file. Besides a Kindle, its page lists the Kindle app, Apple Books, Dropbox and PocketBook as destinations, and Kobo isn't on the list. The free plan sends 10 articles a month, Premium sends without a cap for $2.99 a month paid yearly or $4.99 paid monthly, and neither needs a card or an account to start.

It wasn't tested here, because it delivers into a Kindle library and the test had none to deliver to.

## What the 3 test pages showed

The pages were picked for licences that allow reuse, and each one tests a different weakness:

- [How to Interpret a Satellite Image](/view/science.nasa.gov/earth/earth-observatory/how-to-interpret-a-satellite-image/), a NASA Earth Observatory article with 22 figures. NASA material is generally not subject to copyright in the United States.
- [Using promises](/view/developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Using_promises), an MDN guide with 36 code blocks, under a Creative Commons licence.
- [EPUB](/view/en.wikipedia.org/wiki/EPUB), the Wikipedia article, under CC BY-SA.

Readplace, percollate and Calibre each ran on all 3, which made 9 files. All 9 finished, and all 9 opened in the Calibre E-book viewer 7.6.0. For Calibre, each page was first saved as a single HTML file.

**No file kept the figures.** None of the 3 files of the NASA article held any of its 22 figures. Readplace's file was 8.7 KB of text and percollate's was 11 KB. Calibre's was 179 KB because it held the site's menus, related stories and feedback form along with the article, and its 61 images still pointed to the web. Readplace's own reader shows this article without figures too, so the loss happens when the article is extracted, before any EPUB is built.

> **What the extractor drops, no converter can put back.**

**Code kept its shape, but not all of it arrived.** Readplace and percollate both kept 34 of the guide's 36 code blocks as preformatted text. Both files start at the "Chaining" section, so the opening section and its 2 code blocks are gone from each. Calibre kept all 36, along with the whole MDN navigation.

**The long page arrived whole from the extractors.** Readplace and percollate both carried the Wikipedia article through to its external links, with its 1 image, the EPUB logo, inside the file. The files were 42 KB and 40 KB. Calibre's 245 KB file held the article plus the sidebar, the footer and the language menu, and the logo stayed a link.

A tool that fetches the link itself, as Readplace and percollate do, gets what the page shows a logged-out visitor, so a paywalled article comes out as its teaser.

## Which one to use

- One article, now, with nothing to install: Readplace's [article to EPUB page](/article-to-epub).
- [Combine up to 10 links in Readplace](/article-to-epub#several-links). For 11 to 50 open tabs, EpubPress can put the selection in one book. At the command line, percollate bundles the links by default.
- Full offline control, with the HTML open for editing: Calibre.
- Articles delivered into a Kindle app or Apple Books without a file in between: Push to Kindle.
- A page built around its figures: open the file before the trip, because none of the 3 tools tested here kept the NASA article's figures.

On a Kindle or a Kobo, [how Readplace builds the file and gets it onto each device](/blog/read-your-saved-articles-on-a-kindle-or-kobo) covers the last step, and [the contrast fixes for e-ink screens](/blog/saved-articles-hold-up-on-e-ink) cover what the page looks like once it is there. A DRM-free EPUB can go the other way too, [into the same reader as a saved article](/blog/drm-free-epub-books-in-the-same-reader).

The question that picks the tool is how many pages go into one file. One page fits a pasted link. A stack of them needs a tool that binds a book.
