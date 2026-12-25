---
title: "X Articles still save after X blanked its pages"
description: "Since 18 December the page behind a post on X is an empty shell, and X Articles briefly failed to save. Readplace now reads them from X's own article API."
excerpt: "The page behind an X Article became an empty JavaScript shell. The article sat one request away."
tldr: "After 18 December the web page behind a post on X arrives as an empty JavaScript shell, and the crawl that read an X Article out of that page started coming back with nothing, 4 days in a row. Readplace now sends the request X's own page sends once its scripts wake up: one call to the article API, answered with the article as typed blocks. The saved copy keeps the headings, lists, quotes, code and full-resolution images, with the cover picture and the publish date, and a read the API refuses fails the save instead of storing the one-line cover post."
slug: "x-articles-still-save-after-x-blanked-its-pages"
date: "2026-12-25"
lastModified: "2026-12-25"
author: "Fayner Brack"
keywords: "save x articles, read x articles later, x article reader, save twitter articles, x com blank page, x articles not loading, x removed server side rendering, read it later for x, readplace"
---

Somewhere past 18 December, x.com stopped putting posts in its pages. The HTML behind a post's permalink now arrives as a shell: scripts, a few meta tags, and no post.

A browser runs the JavaScript and the post appears a moment later. Anything that reads the page as a page gets the shell.

For most saves that changed nothing. A plain post was already read through X's public oembed endpoint, which answers with the text and leaves the page alone, [the path that has carried tweets since April](/blog/save-pages-without-getting-blocked?utm_source=blog-x-articles-still-save-after-x-blanked-its-pages&utm_medium=internal&utm_content=post-save-pages-without-getting-blocked).

X Articles are the exception, and they broke.

## The article lived in the page

An X Article is X's long-form format: a titled piece with headings and images, the kind of writing a read-it-later queue exists for. It hangs behind a regular post, the cover. Saving one means saving the cover's permalink, and the cover's shortened link unrolls to an x.com/i/article address, which is how a save tells an article cover from a plain post.

The oembed answer holds the cover's one line, not the piece behind it. So for an article, the crawl went on to the page, where the full text sat laid out in the HTML. Until 18 December, it did.

A daily check saves a fixed list of real links, one for each shape of URL that has broken a save before, and an X Article is on it. On 19 December that save came back with nothing to read. The page was a shell, and [every attempt to open it in a real browser](/blog/a-save-the-site-hung-up-on-gets-a-real-browser?utm_source=blog-x-articles-still-save-after-x-blanked-its-pages&utm_medium=internal&utm_content=post-a-save-the-site-hung-up-on-gets-a-real-browser) was refused.

It failed the same way on 20, 21 and 22 December. For those 4 days a reader saving an X Article kept the card and the link on it, and the reading copy failed.

## The question the page would have asked

The article hadn't moved. When a browser opens the shell, the scripts inside it ask X's API for the content, carrying a public token X hands to every visitor, signed in or not. The request sits in plain view in a network tab: one call to an endpoint named ArticleByTweetId, with the cover post's id.

> **The page stopped carrying the article. The article kept answering, one request away.**

Since 23 December, Readplace sends that request itself when a save lands on an article cover. What comes back isn't rendered HTML but the structure underneath it: the article as a list of typed blocks, each block declaring what it is.

## What a block-shaped article keeps

Structure survives translation better than scraped markup does. A heading block becomes a heading under the article's title, up to 5 levels deep. List items fold back into lists and a quote into a blockquote.

A code block keeps its line breaks instead of having them smoothed into spaces. Bold, italics and links arrive as ranges over the text, naming the exact characters they cover, so the formatting lands where the author put it.

Images come with the address of the original upload rather than the compressed copy a timeline shows. The cover picture and the date of first publication come through too, so the card in the queue gets the right image and the right day.

A post embedded inside the article arrives as its id alone, and the saved copy renders it as a link to that post. TBH that's thinner than what X renders there, and it beats a hole in the text.

## A refused read fails the save

The new path keeps one hard rule. When the article API answers with an error, or with a shape the parser can't read, the save fails and says so.

The tempting fallback was already fetched and sitting right there: the oembed answer, the cover's single line and its shortened link. Storing that would make a card read as saved while holding none of the article. A failed save can be tried again. A stub posing as an article can't.

## The next long read off the timeline

The daily check still saves its X Article, against the API now. The day X changes the answer again, the first failure shows up there rather than in a reader's queue.

The long reads X's timeline turns up can keep going to [readplace.com](/?utm_source=blog-x-articles-still-save-after-x-blanked-its-pages&utm_medium=internal&utm_content=home) as they pass, and each opens later as the article, not as the shell the web now hands back.
