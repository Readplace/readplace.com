---
title: "A YouTube video saves as a page you can read"
description: "Under a long YouTube video sits a write-up: chapters, the maker's links, corrections, credits. Saved to Readplace, a watch link now opens as that write-up laid out as a page, each chapter a link into the video at its second. 10 of the 15 videos saved since 2026-11-19 used to collapse into one run-on paragraph."
excerpt: "The write-up under a YouTube video used to save as one run-on paragraph. Now it reads as a page."
tldr: "Long YouTube videos carry a written half: chapters, the maker's links, corrections, credits. A watch link saved to Readplace now opens as that write-up, with the video's poster on top, the channel line under it, the description in paragraphs, and each chapter a link that starts the video at its second. Of the 15 videos saved in production since 2026-11-19, 10 used to collapse into one run-on paragraph, because ordinary watch pages leave out fields the first version of the rule demanded. Those shapes parse now, and a page served as an empty shell or a bot wall keeps a card with the title, poster and channel instead of failing the save."
slug: "a-youtube-video-saves-as-a-page-you-can-read"
date: "2026-11-28"
lastModified: "2026-12-25"
author: "Fayner Brack"
keywords: "save youtube video to read later, read youtube video description, youtube chapters as links, youtube description reader view, read it later for youtube videos, youtube watch later alternative, save youtube video notes and links, readplace"
---

Chapters, sources, corrections, credits: under a long YouTube video sits a write-up the maker typed by hand. YouTube folds it behind "...more", and the fold keeps most of it unread.

A watch link saved to Readplace now comes back as that write-up, laid out as a page. The video's poster sits on top, linked to the video on YouTube. One line under it names the channel, the upload date and the view count, with the channel name linked to its page. Then the description, paragraph by paragraph, with the maker's links kept where they were typed.

> **The description is the half of a video that was written to be read.**

## Chapters arrive as a table of contents

A chapter line, the timestamp and its label, becomes an entry in a list, and each entry links into the video at that second. The saved page reads as a table of contents for the recording: skim the list, pick a segment, and the link opens the video already there.

A 3-hour interview arrives already indexed, because the maker did that work in the description. The save keeps the index instead of flattening it.

## Links point where the maker pointed

YouTube wraps an outbound link in its own redirect page. The saved copy unwraps each one and keeps the destination, so the paper or the repository under discussion is the link's real target. A link to another video stays a watch link, its timestamp included.

## The failures were ordinary videos

A watch page isn't shaped like an article, so a rule of its own reads it, the way [a saved pull request is rebuilt from its discussion](/blog/save-a-github-pull-request-keep-the-discussion?utm_source=blog-a-youtube-video-saves-as-a-page-you-can-read&utm_medium=internal&utm_content=post-save-a-github-pull-request-keep-the-discussion). The rule reads ytInitialData, the block of data the player itself boots from, and lays the page out from that.

The first version of the rule expected the fields a fully dressed video carries, and ordinary videos kept leaving them out. A chapter list that opens at 0:00 carries no start time for the zero. A description with no links carries no link table, and some descriptions are empty. A collaboration video names its channels in a field of its own, and some pages hold the data in a different script tag.

On each of those, the rule stepped aside without a word. The save fell to a generic renderer that collapses the description into one run-on paragraph, timestamps buried mid-line. Of the 15 YouTube videos saved in production since 2026-11-19, 10 came back that way.

Those shapes parse now. The silence went with them: a watch page the rule can't read leaves a log line naming the video and the reason, so the next odd shape turns up as a line to fix rather than a quiet downgrade.

## A bot wall keeps a card

Some watch pages arrive with nothing to rebuild. YouTube serves a crawler an empty shell at times, or a "Sign in to confirm you're not a bot" wall. A save like that used to fail with nothing to show. It keeps a card now, with the title, the poster frame and the channel. The card holds the video's place in the readlist until it gets watched. When YouTube turns down even that lookup for a video that still exists, the save fails as it did before.

## Paste the next watch link

The videos worth saving tend to be the long ones, and the long ones are where makers write chapters and cite their sources. [An uploaded recording already comes back as a timestamped transcript](/blog/read-a-recording-instead-of-scrubbing-through-it?utm_source=blog-a-youtube-video-saves-as-a-page-you-can-read&utm_medium=internal&utm_content=post-read-a-recording-instead-of-scrubbing-through-it). A watch link asks less: paste one at [readplace.com](/?utm_source=blog-a-youtube-video-saves-as-a-page-you-can-read&utm_medium=internal&utm_content=home), and the page that comes back is the written half of the video, chapters first.
