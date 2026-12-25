---
title: "A save the site hung up on now gets a real browser"
description: "Some servers cut a save's connection without a byte of answer, and the save just failed. Readplace now sends a real browser before calling it failed."
excerpt: "A server that cuts the stream mid-save no longer gets the last word: a real browser goes next."
tldr: "Some servers accept the crawler's connection, take the request, and then cut the stream without answering a byte. 23 saves across 3 sites failed that way on 21 November, each one logged under a 2-word cause: \"fetch failed\". A save whose final fetch ends in curl's exit code 92, the HTTP/2 stream reset, with no HTTP answer on any leg, now goes to a real browser for one direct attempt before the failure is final. A certificate error, a cancelled save or a page that answered with a status still fails as it did."
slug: "a-save-the-site-hung-up-on-gets-a-real-browser"
date: "2026-12-06"
lastModified: "2026-12-25"
author: "Fayner Brack"
keywords: "failed to save link, page won't save, read it later fails to save, http2 stream reset, err_http2_protocol_error, curl exit code 92, headless browser fallback, web crawler reliability, readplace"
---

"Readplace couldn't load the full article from this site" is the sentence Readplace shows when its crawler runs out of ways to fetch a page. On 21 November, 23 saves across 3 sites ended on that sentence, and the log behind every one of them named the same 2-word cause: fetch failed.

That was the whole explanation.

The sites were up. Each page opened in an ordinary browser without complaint, which is the kind of crawler failure that stings: the article is right there.

## A hang-up without a status code

The crawler tries a page over 3 transports in turn: a plain fetch, a dedicated HTTP/2 attempt, then curl. On these saves the first leg threw a bare "fetch failed" with its cause left empty, the HTTP/2 leg hit a protocol error, and curl ended the run with the only detail worth having: exit code 92, the code curl reserves for an HTTP/2 stream cut before it closed cleanly.

Exit 92 draws a precise picture. The server accepted the connection, finished the TLS handshake, took the request, and then reset the stream without sending a byte back. Some hosting stacks answer this way when a client's HTTP/2 traffic doesn't look like a browser's.

There was no status code to read, because nothing was ever sent.

## The browser stayed on the shelf

For pages that refuse an ordinary client, Readplace keeps a heavier tier: a real browser that loads the page the way a reader's would. [The Cloudflare double-fetch bug from May](/blog/save-pages-without-getting-blocked?utm_source=blog-a-save-the-site-hung-up-on-gets-a-real-browser&utm_medium=internal&utm_content=post-save-pages-without-getting-blocked) was the kind of refusal that tier is for, a block that named itself in a header.

Routing to the browser runs on classification. A failure the crawler recognizes as a block escalates. A failure it cannot classify does not, and a "fetch failed" with no cause attached classifies as nothing at all.

So the 23 saves failed on the cheap transports and stopped, while the one fetch that stood a chance was skipped.

> **A failure the crawler can't name is a failure it can't route.**

## The record came before the fix

The first change wasn't routing. It was logging. Each failed leg now records a bounded identity: the error's name, its code, up to 4 nested causes, the curl exit code, and the classification the crawler settled on. Identifiers only, with no URLs, headers or bodies in any of it.

A recrawl of the failed pages on 3 December showed the same signature end to end. A blank primary failure, a protocol error on the HTTP/2 leg, exit 92 from curl, and not one HTTP answer across the run.

That exact signature is narrow enough to act on.

## One browser attempt

A direct run that ends in curl's exit 92 with no HTTP answer, where every earlier leg was the blank "fetch failed" or a recognized transport signal, now qualifies for one more fetch. The save stays pending instead of failing, and the page goes to the browser tier for a single direct attempt, carrying along whatever the earlier legs had already collected.

Only the plain browser runs for this reason. The proxied legs that a confirmed block can escalate to stay out of it, so an unexplained hang-up costs one browser visit and nothing more.

Not every dead end qualifies. A certificate failure, a cancelled save, a deadline that ran out, a forbidden redirect, and any page that managed to answer a status all fail exactly as they did before, because each of those already has a name, and a browser wouldn't change what it means.

## What the next reset meets

A page that cuts the stream now gets a knock from a real browser before its save is allowed to fail. Whether that brings back the 3 sites from November is a fair question, and the answer now belongs to a browser rather than to a classifier holding a 2-word error. TBH, a site that cuts a browser's stream too will still end the save the old way.

The links that failed that week can be pasted into [readplace.com](/?utm_source=blog-a-save-the-site-hung-up-on-gets-a-real-browser&utm_medium=internal&utm_content=home) again. The crawler that meets the reset this time doesn't stop at curl.
