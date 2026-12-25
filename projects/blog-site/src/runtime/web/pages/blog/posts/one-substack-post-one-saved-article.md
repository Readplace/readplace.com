---
title: "One Substack post, one saved article"
description: "A new Substack tracker shape saved as an article of its own, so one newsletter post could make 2 cards. The tracker now resolves to the post it opens."
excerpt: "A tracker link made a second copy of a newsletter post. An issue's links land as one card now."
tldr: "Substack moved the tracker links in its emails to a new shape, substack.com/redirect/2/ followed by an opaque token, and the shape wasn't on the list of wrappers Readplace resolves before saving: the tracker saved as an article of its own, and one Pragmatic Engineer issue sat in a readlist as 2 cards. The shape is on the list now. A versioned tracker is followed once to the post it opens, the referral tag the redirect appends is dropped there, and the headline and tracker links land as one saved article, while the Listen link keeps its player and stays a save of its own. The email page reads a saved tracker through to its destination, and a repair script removed the duplicate the gap had already made."
slug: "one-substack-post-one-saved-article"
date: "2026-12-08"
lastModified: "2026-12-25"
author: "Fayner Brack"
keywords: "save substack posts, substack read it later, substack newsletter duplicate saves, substack redirect link, newsletter tracker links, duplicate article saves, the pragmatic engineer newsletter, readplace"
---

Saving an article twice lands on the first save. An article lives under its address, and the readers who save that address share one copy, so a second save finds the card that already exists.

Then Substack changed the shape of the links in its emails, and one [Pragmatic Engineer](/view/newsletter.pragmaticengineer.com/) issue turned up as 2 cards: the same post, under 2 addresses, each card with its own read state.

## 3 links to the same post

A Substack email reaches one post along several paths. The headline carries the post's own address with a subscriber token on it. The Listen link carries the same address plus play_audio=true, the parameter that opens the audio player.

The trackers are the third path. A tracker is substack.com/redirect/2/ followed by an opaque token, with nothing of the destination in it, and clicking one gets a redirect to the post with a referral tag appended to the address.

On the paid plan, Readplace can save [the links a newsletter brings](/blog/save-newsletter-links-to-your-readlist?utm_source=blog-one-substack-post-one-saved-article&utm_medium=internal&utm_content=post-save-newsletter-links-to-your-readlist) into the "All" readlist when the issue arrives. Each path becomes a save, so the 3 paths should come out as 2 articles: the post, and the post with its player open.

## One path segment off the list

Trackers are ordinary mail furniture, and the saver keeps a list of their shapes: beehiiv's long tokens, Quora's qemail links, Substack's own substack.com/redirect/ with a token after it. A link matching a shape isn't saved as itself. It's resolved to the page it opens first, and the save lands under that page's address.

The new links differ from the old ones by one path segment, /redirect/2/ where /redirect/ used to be. That segment was enough to fall off the list.

So the tracker saved as an ordinary address. The crawl behind it followed the redirect and came back with the post, but the article's identity stayed the tracker's address, and the same post now existed twice.

> **An address the save can't see through becomes an article of its own.**

The referral tag would have split the save on its own. The redirect doesn't answer with the bare post address. It appends r= and a reader code, and an address with one extra parameter is a different address, so resolving the tracker without cleaning its landing would still have made a second card.

## Followed once, saved once

The versioned shape went on the list on 8 December. A substack.com/redirect/2/ link is followed once, before anything is written, and the save takes the address the redirect answers with.

The referral tag comes off at the landing. With it gone, the headline link and the tracker resolve to the same address, so they land as one card. play_audio stays on the Listen link on purpose, and the issue and its audio player remain 2 saves.

The tag only comes off where it was seen doing damage: on this newsletter's posts. Another Substack's referral tag keeps its save apart until there's a duplicate to show for it, because each rule in this part of the code is paid for with a measured case.

A tracker that has been followed before isn't followed again. The destination is recorded with the save, and a repeat of the same tracker reads the record instead of knocking on substack.com a second time.

## The card that was already doubled

Fixing new saves left the split that had already happened. A repair script removed the redundant copy where it had landed, and each write was conditional on the row still holding exactly what the script had read, so a card touched in the meantime would be skipped rather than merged blind.

The email page keeps up too. A tracker link in [an opened newsletter](/blog/newsletter-links-show-when-already-saved?utm_source=blog-one-substack-post-one-saved-article&utm_medium=internal&utm_content=post-newsletter-links-show-when-already-saved) reads through to its recorded destination before deciding whether to show Saved, so the tick lands on the link whichever address the save sits under.

The reading side of a Substack subscription can live at [readplace.com](/?utm_source=blog-one-substack-post-one-saved-article&utm_medium=internal&utm_content=home). On the paid plan, connect [Gmail](/blog/introducing-gmail-integration?utm_source=blog-one-substack-post-one-saved-article&utm_medium=internal&utm_content=post-introducing-gmail-integration) and choose to save an issue's links, or forward the newsletter to a Readplace address, and each issue's links become saved articles on arrival, trackers resolved before anything is written.

What reaches the readlist is the post, once.
