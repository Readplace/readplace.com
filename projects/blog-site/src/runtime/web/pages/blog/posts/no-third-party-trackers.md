---
title: "How Readplace Counts Visits and Measures EPUB Ads"
description: "How Readplace counts visits, when it sends reports to Meta for EPUB ads in Australia and how to turn sharing off."
excerpt: "What Readplace counts on its own servers and what it sends to Meta for EPUB ads in Australia."
tldr: "Readplace counts visits with a salted IP hash. In Australia, it may also automatically report to Meta a first visit that starts on the EPUB converter or its guide, and that you opened more pages in the next 7 days. This can happen even if you came directly or from Google Search. You can turn off future reports on the privacy policy page."
slug: "no-third-party-trackers"
date: "2026-06-04"
lastModified: "2026-12-25"
author: "Fayner Brack"
keywords: "privacy read it later, no Google Analytics, first-party analytics, anonymous cookie, Pocket alternative privacy, cookieless analytics, read it later privacy"
---

Open the network tab on most apps and you find a crowd. Google Analytics, a few ad pixels, a session recorder, tag managers that load more tags, and each one ships a little of your behaviour to a company you did not pick.

Open the same tab on Readplace and the list is short.

One thing the network tab can't show is what a server sends to another server. That matters for Readplace's EPUB ads in Australia.

A read-it-later app sees what you save. Your readlist is a record of what you worry about, what you want to learn, and the things you keep to yourself. That list deserves better than an ad network.

I still want to know whether the product works. Did a Hacker News post send 100 readers or 5? Do people who try the public reader come back and save something? Two small tools answer questions like those, and both run on my own servers.

## The IP hash counts visitors

The first tool is a salted hash.

Take a visitor's IP address, mix in a secret that lives only on the server, run it through SHA-256, and keep 16 characters of the result.

The same IP makes the same short string. That gives me a rough count of distinct visitors without putting the address in the visitor count.

The visitor count uses the hash. The separate reports for EPUB ads described below include the IP address itself.

## Two cookies link a first visit to a first save

The hash has a limit.

It cannot follow a single person from the homepage to the moment they save their first article, because people share office Wi-Fi and switch from phone to laptop, and the hash blurs those steps together.

So I added two cookies. One holds a random id and nothing else, with no name, no email, and no link to your account until you sign in. The other records where you landed and which campaign sent you.

They set on your device, they report back only to Readplace, and together they show me the path from first visit to first save.

Those cookies are first-party. Your browser sends them to Readplace.

## What Readplace sends to Meta

In Australia, Readplace may automatically tell Meta about your visit if the first page you open on readplace.com is the EPUB converter or [the guide to turning a web page into an EPUB](/blog/turn-a-web-page-into-an-epub?utm_source=blog-no-third-party-trackers&utm_medium=internal&utm_content=post-turn-a-web-page-into-an-epub). This applies when you open it directly, arrive from Google Search or follow a paid Readplace ad on Facebook or Instagram. Readplace uses the reports to measure those ads and show you Readplace ads again.

Readplace doesn't start reporting if you're signed in or it recognizes a previous visit to any page on the site. A different browser or device, or cleared or expired cookies, can make you look new.

A first-party cookie links events for up to 7 days from that visit. Readplace may report the visit, when an EPUB is ready, when it sends the file to your browser and when you create an account. It reports each of those at most once. While you're signed out, it may also report that you opened another page, giving only the home page's address, not which page it was.

Readplace sends reports through Meta's Conversions API. No Meta JavaScript loads in your browser. Reports include the event name, time and ID, the public address of the converter, its guide, the signup page or the home page, your IP address, your browser's user agent and, for a Meta ad, the click ID. Readplace leaves out your email address, the link you paste, article titles and text, search terms and reading history.

Meta may match the reports to your account, personalize ads and process the data overseas, including in the United States. Readplace stops sending reports after 7 days. Meta sets its own retention period.

You can [turn off future reports](/privacy#ad-measurement) and still use the converter. A separate first-party cookie remembers that choice for a year. Readplace also respects Global Privacy Control and Do Not Track. Turning off sharing can't recall earlier reports or immediately remove you from an ad audience. See the [privacy policy](/privacy#ad-measurement) for details.

## The short list I hold

Here is what usually loads in your browser on a Readplace page: the app's own code, the Inter web font from Google Fonts, one session cookie to keep you logged in, two first-party cookies to measure the path to a first save, one that remembers which test version of the home page you were shown, and a few functional cookies that remember things like a banner you dismissed or a save you started before signing in. The icons are inline SVG in the page itself, so they come from the same server as everything else.

That leaves the font as the only thing on the list I do not serve myself. It used to have company. The small library that powers the interface came from a public CDN until I moved it onto Readplace's own servers, which took one request off the list and one company off the set of people who can see that you loaded a page here.

The privacy policy says the same thing in plain words.

Plenty of reading apps promise privacy on the marketing page, then load Google Analytics on that same page, so the promise and the code disagree. I would rather the code match the promise, even when nobody is checking.

## Check it yourself

You do not have to take my word for any of this.

Open your browser's developer tools, load readplace.com, and read the network and cookie tabs. You can see what loads and which cookies are set. The reports to Meta travel directly from Readplace's server, so they won't appear here.

Then start a readlist and watch how little it costs you to do that. Save your first article at [readplace.com](/?utm_source=blog-no-third-party-trackers&utm_medium=internal&utm_content=home).
