---
title: "Arabic and Hebrew articles now open right to left"
description: "A saved article in Arabic, Hebrew or Persian opened pinned to the left edge. The reader now lays it out right to left, taking the direction from the text."
excerpt: "An Arabic article opened at the left edge, its punctuation on the wrong side of its sentences."
tldr: "Right-to-left scripts were laid out as if they ran left to right: an Arabic or Hebrew article started at the left edge, punctuation on the wrong side of its sentences, because cleaning a page for the reader drops the direction its publisher declared and nothing wrote one back. The title, the body and each section of a book now carry dir=\"auto\", so the browser takes the direction from the first letter of the stored text itself. Articles saved long ago lay out correctly on their next open, with no recrawl. Quote bars, list indents and tables turn with the text, code keeps reading left to right, and a formula wider than the screen scrolls sideways instead of spilling off an edge the page can't reach."
slug: "arabic-and-hebrew-articles-now-open-right-to-left"
date: "2026-12-27"
author: "Fayner Brack"
keywords: "read arabic articles later, arabic read it later app, hebrew article reader, right to left articles, rtl reading app, save arabic articles, persian article reader, bidirectional text, readplace"
---

Arabic starts at the right edge of the page and runs left. Hebrew and Persian run the same way. Readplace's reader laid every article out left to right regardless, so a saved piece in any of these scripts opened pinned to the wrong edge, commas and question marks stranded at the far ends of their sentences.

The words themselves weren't the problem. The letters sat in the right order and said what the writer wrote. Missing was the one attribute that tells a browser which way a paragraph flows.

## The direction was swept out with the clutter

A publisher writing in Arabic marks the page for it, a `dir="rtl"` on the body or the article element, and the browser handles the rest. That mark never survived the trip into the queue.

[Cleaning a page for the reader](/blog/read-any-article-clean-reader?utm_source=blog-arabic-and-hebrew-articles-now-open-right-to-left&utm_medium=internal&utm_content=post-read-any-article-clean-reader) means stripping most of what a publisher piles onto it, and the attribute carrying the direction went out with the clutter. The reader printed no direction of its own. Told nothing, a browser falls back to left to right. That's the right guess for English and the wrong one for every right-to-left script.

So the failure was quiet. There was no error and no blank card, just an article a reader of Arabic had to take in with each line starting at the wrong end.

## The first letter decides

Since 26 December the title, the body and each section of a book carry `dir="auto"`. The browser finds the first letter that has a direction and lays the text out the way that letter runs.

A Hebrew article turns right to left, headings, paragraphs and quotes included. An English one doesn't move.

> **An article's direction now comes from its own first letter, not from the reader's default.**

Nothing is recrawled for this. The direction is read off the stored text each time the page is served, so an Arabic article saved months ago lays out correctly on its next open.

One edge is worth naming: `dir="auto"` trusts the first letter, so an Arabic article that opens with an English word keeps reading left to right. In 737 items pulled from Arabic, Hebrew and Persian news feeds, 3 opened with a Latin letter, and all 3 came from one site. The first letter earns the trust.

## Quote bars and list indents turn with the text

Direction is more than where a line starts.

A quote in the reader carries a bar down its side, and that bar sat on the left whatever the text did. It now sits on the side the quote starts from. List indents moved the same way, and a table whose words run right to left lines its text up to the right, rounded corners included.

Code is the exception, on purpose. A code block or a stretch of inline code is left-to-right material whatever language surrounds it, so both hold their direction inside a right-to-left article.

Formulas asked for a trade. Laid out right to left, a formula wider than a phone screen would spill off the left edge, where the page can't scroll. An article or book section in a right-to-left script that holds one now scrolls sideways on its own, so the whole formula stays reachable.

## The parts that stay put

The contents list, the cards in a readlist, the emails and the EPUB download are unchanged for now. The reading view is where the hours go, so it went first.

The article carries no language mark either. The page's own language isn't stored, and TBH a guessed one printed into the markup would be worse than none. The direction ships now, and the language tag waits for a stored fact to back it.

[Scans in Arabic were already read](/blog/readplace-now-reads-scans-in-15-languages?utm_source=blog-arabic-and-hebrew-articles-now-open-right-to-left&utm_medium=internal&utm_content=post-readplace-now-reads-scans-in-15-languages) at save time. The reading view now keeps up its end: a piece in Arabic, Hebrew or Persian saved at [readplace.com](/?utm_source=blog-arabic-and-hebrew-articles-now-open-right-to-left&utm_medium=internal&utm_content=home) opens the way its writer set it down, first word at the right edge.
