---
title: "Pocket Shut Down in 2025: How to Recover Your Reading List"
description: "Pocket closed on July 8, 2025. If you missed the export, your articles are often still recoverable. Here's how to find them and move to Readplace."
excerpt: "Pocket went offline on July 8, 2025, and old emails and browser history can still hold the links."
tldr: "Pocket shut down July 8, 2025. If you missed the export window, check your email for Pocket confirmation messages, browser history for getpocket.com URLs, the Wayback Machine, and linked services like IFTTT. If you have the export file, open the Import Links page and use the \"Upload a file\" tab. Pick the file, untick anything you don't want, then click Import. An account is needed only for that last click. Files over 4.5 MB or above 2,000 links have to be split into smaller files first."
slug: "pocket-migration"
date: "2026-05-06"
lastModified: "2026-12-25"
author: "Fayner Brack"
keywords: "Pocket migration, Pocket export, Pocket alternative, move from Pocket, Pocket shut down 2025, Pocket replacement"
---

I went to getpocket.com in July 2025 to grab the export I had put off for years, and the app was already gone. Pocket had shut down on July 8. Mozilla acquired it back in 2017, slowed the work down over the years, and then pulled the plug. The export stayed open until November 12, 2025, and I did not find that out in time.

So this is the story of getting that reading list back without the export tool, and what I learned moving it into Readplace.

## How Pocket got to the shutdown

Mozilla bought Pocket for an undisclosed amount in 2017. The team stayed small and the roadmap thinned out, and feature updates came less and less often.

By early 2025 Pocket was running in maintenance mode. Mozilla posted the shutdown notice on May 22, 2025. The app went offline on July 8, 2025, and exports stayed open until November 12, 2025.

The export tool produced one file with every saved URL and its title in it.

If you grabbed that file, you already have what you need and you can skip ahead. I did not grab it, and that is where the work started.

## Recovering a library with no export file

The Pocket app was offline. But the articles I had saved over the years had left copies in a handful of other places, and that is what I went after, one source at a time.

I started with email.

Pocket used to send a confirmation message every time you saved something, at least to some accounts, so I searched my inbox for "Pocket" and "getpocket.com" and pulled the URLs out of those messages. That gave me a first batch of links.

Then I checked browser history. I had read a lot of saved articles through Pocket's web app, and those reader URLs were still sitting in Chrome's history.

A search for "getpocket.com/read" surfaced them. Most browsers keep about 90 days of history by default, and some keep more, so the older saves were thin here.

Next I tried the Wayback Machine. The Internet Archive had crawled plenty of Pocket profiles and public lists over the years.

I went to web.archive.org, searched for my old profile URL, and several cached snapshots came back with saved article links inside them.

Last I went through linked accounts. Years earlier I had wired Pocket up to IFTTT, and that recipe had logged each URL it saw. Zapier and Buffer do the same thing if you connected them.

> **No single source gave the whole library back. Each one returned a fragment, and the more places I checked, the more I got back.**

None of these methods rebuilt my full library on its own. Each one returned a piece of it.

Between the 4 of them I got most of what I cared about back, and the rest I let go.

## Importing into Readplace

Once I had the links in a file, the rest was quick. The importer sits on the [Import Links](/import?utm_source=blog-pocket-migration&utm_medium=internal&utm_content=import) page, under the "Upload a file" tab. I chose the file, clicked Upload, and Readplace listed every URL it found. I unticked the few I no longer wanted, clicked "Import N selected", and the cards showed up in my readlist right away. Titles and excerpts filled in over the next minute or two.

The importer lists every URL the file holds. On the free plan, links over the day's limit for new saves stay selected for the next day.

Tags, highlights, and read/unread state do not come across, because Readplace imports only the URLs. The importer reads any text-shaped file the same way, so there is nothing more to bring over.

One snag worth knowing about. If your file runs over 4.5 MB or holds more than 2,000 links, split it into smaller files and import them one at a time.

After the import I opened my [reading list](/queue?utm_source=blog-pocket-migration&utm_medium=internal&utm_content=queue) again and spot-checked a handful of entries to confirm the titles and URLs lined up.

If you came out of the recovery step with a pile of loose URLs and no export file at all, you can still rebuild by hand. Install the Readplace browser extension for [Chrome](/install?client=chrome&utm_source=blog-pocket-migration&utm_medium=internal&utm_content=install-chrome) or [Firefox](/install?client=firefox&utm_source=blog-pocket-migration&utm_medium=internal&utm_content=install-firefox) and save the recovered articles one at a time. It is slower, but it works.

The [Pocket alternative page](/pocket-alternative?utm_source=blog-pocket-migration&utm_medium=internal&utm_content=pocket-alternative) shows what transfers before you upload anything.

## What you had in Pocket vs. what you get in Readplace

| Feature | Pocket | Readplace |
|---------|--------|-------|
| Save articles from browser | Yes | Yes (Chrome, Firefox) |
| Reader view | Yes | Yes |
| AI summaries | No | TL;DR for every article |
| Tags | Yes | Readlists (up to 15), no tags |
| Highlights | Yes | Yes |
| Full-text search | Yes (Premium) | No |
| Offline reading | Yes (mobile) | Yes (web and iPhone) |
| Mobile app | iOS, Android | iPhone and Mac (App Store), Android (Google Play) |
| Data export | Yes (until November 12, 2025) | Anytime, even after cancelling |
| Dark mode | Yes | Yes |

Readplace is smaller than Pocket was. It has no tags, and its apps cover iPhone, Android and Mac.

What it does have is an AI-generated TL;DR for every saved article, which Pocket did not offer. If you want to see how the current options stack up against each other, I wrote up the [best read-it-later apps](/blog/best-read-it-later-apps-2026?utm_source=blog-pocket-migration&utm_medium=internal&utm_content=post-best-read-it-later-apps-2026). [Readplace vs Instapaper](/blog/readplace-vs-instapaper?utm_source=blog-pocket-migration&utm_medium=internal&utm_content=post-readplace-vs-instapaper) sets Readplace against the app many Pocket readers moved to.

## AI summaries for imported articles

Once your articles land, Readplace writes a short AI summary for each one when it comes up on a page of your readlist or you open it. The summaries show up as each article finishes processing.

There is no button to press.

The work runs in the background, so articles further down the readlist get their summaries when you reach them.

## Common questions

**Can I still export from Pocket?**

No. The app went offline on July 8, 2025, and the export closed on November 12, 2025.

If you downloaded the export file before November 12, 2025, it still works fine. If you did not, the recovery steps above are your best shot.

**How do I import Pocket articles into another app?**

Most read-it-later apps take the export file that Pocket handed out. Readwise Reader, Instapaper, and Raindrop.io all read it, and so does Readplace. Open [Import Links](/import?utm_source=blog-pocket-migration&utm_medium=internal&utm_content=import), upload the file under the "Upload a file" tab, and confirm the link list. If your export is a .zip, unzip it first. For files over 4.5 MB or imports above the 2,000-URL cap, split the export into smaller files and import them one at a time.

**I lost my Omnivore reading list too. Can Readplace help?**

Yes. Omnivore shut down in November 2024. If you still have an Omnivore data export, upload it on the same Import Links page. For the longer version of what happened there, see [Omnivore alternative: a read-it-later app with no investors](/blog/omnivore-alternative?utm_source=blog-pocket-migration&utm_medium=internal&utm_content=post-omnivore-alternative).

The lesson I took from this is small and a little embarrassing. Export your data the day a service announces it is closing, and keep that file somewhere you control, because the recovery dance afterward only ever returns part of what you had.
