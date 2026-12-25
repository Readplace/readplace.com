---
title: "Saved Newsletters Stop Sitting Unread in Gmail"
description: "Mark newsletters read in Gmail once they are saved. Readplace marks the original read and labels it, for the senders you chose and no other mail."
excerpt: "A saved newsletter no longer sits unread in Gmail, waiting to be cleared a second time."
tldr: "The Gmail copy of a newsletter Readplace saved used to stay bold and unread, waiting to be cleared by hand. Readplace now labels the original `imported-to-readplace` and marks it read, once everything the email selected to save has actually been saved. It covers only the senders mapped to a readlist, and Google asks for the permission when Gmail is connected."
slug: "saved-newsletters-stop-sitting-unread-in-gmail"
date: "2026-11-01"
lastModified: "2026-12-25"
author: "Fayner Brack"
keywords: "mark newsletters as read automatically, gmail newsletter label, unread newsletters gmail, newsletter overload, gmail integration read it later, mark email read after saving, imported-to-readplace, inbox zero newsletters, readplace"
---

*Updated 25 December 2026: since 26 November, Readplace does this for every sender mapped to a readlist. The checkbox and the "Apply to earlier emails" button described below are gone, and Google asks for the permission when Gmail is connected. A mailbox connected without it keeps saving newsletters, and the originals stay unread until Gmail is reconnected.*

Gmail's unread count can't tell a newsletter Readplace already saved from mail nobody has answered yet. An issue that landed in a readlist this morning stays bold in the inbox, adding to a count it no longer belongs in.

[Connecting Gmail to Readplace](/blog/introducing-gmail-integration?utm_source=blog-saved-newsletters-stop-sitting-unread-in-gmail&utm_medium=internal&utm_content=post-introducing-gmail-integration) left that copy alone on purpose. The launch post promised it plainly: Readplace archived nothing there and marked nothing read.

That was the only choice until this week.

## One checkbox per sender

When this shipped, each sender mapped to a readlist carried a box on its card under [Connectors](/newsletters?utm_source=blog-saved-newsletters-stop-sitting-unread-in-gmail&utm_medium=internal&utm_content=newsletters): "Mark imported emails as read and label them `imported-to-readplace`". Ticked, it covered that sender's issues alone. The rest of the mailbox stays out of scope.

The first tick was also where Google's consent screen appeared. Connecting Gmail did not ask for the right to change mail back then, so the permission was requested at the moment it gained a purpose.

Refusing it stored nothing: the box stayed unticked and the option stayed off. Once the permission was granted, the dialog that maps a new sender offered its own box, pre-ticked.

## Marked only after the save lands

> **The Gmail original changes only once everything the email selected to save is actually saved.**

A mapped email can save the issue itself, the articles it links to, or both. Readplace follows each of those saves and touches Gmail when the last one is safely written. A save that is held, truncated or failed leaves the original exactly as it was.

The change to the email is small: the `imported-to-readplace` label goes on, and the unread flag comes off. Nothing is archived and nothing moves, so the issue is still in the inbox, under any labels it already had. The label doubles as a record, and a Gmail search for `label:imported-to-readplace` lists every issue Readplace has marked read.

Summaries and filing keep running after the save, and the mailbox does not wait for them. An issue deleted from Gmail before its save finished is noted and left at that.

## Earlier issues caught up

The checkbox governed the saves made after it was ticked. For the rest, the sender's card offered "Apply to earlier emails".

That backfill walked back through the sender's mail and gave each fully saved issue the same treatment, whether it arrived through the 30-day import or was forwarded as it landed. It acted only on proof that every piece of an email was saved. Readplace began keeping that proof on 4 October 2026 for emails and on 13 October 2026 for whole saved issues, so anything saved before then was left alone rather than guessed at.

## Off was the default

A mailbox whose boxes were all unticked behaved exactly as the launch post described: Readplace read what the mappings asked it to read and changed nothing.

Unticking a box stopped the marking at once and cancelled its running backfill. What was already labelled stayed labelled, and a change already on its way to Gmail still landed. The permission itself stayed granted, so ticking the box again later took effect without another consent screen.

The marking ships inside the [Gmail integration](/blog/introducing-gmail-integration?utm_source=blog-saved-newsletters-stop-sitting-unread-in-gmail&utm_medium=internal&utm_content=post-introducing-gmail-integration-paid), which comes with a paid subscription.

## The sender to start with

The marking earns the most on the sender whose issues stack up fastest. That sender's stripe of bold rows is mostly reading Readplace already holds, summarized and filed.

Map it to a readlist under [Connectors](/newsletters?utm_source=blog-saved-newsletters-stop-sitting-unread-in-gmail&utm_medium=internal&utm_content=newsletters-cta), and what remains of the unread count is mail that needs an answer, not reading that already has a home. A mailbox not yet connected starts with a sign-in and 1 pasted address at [readplace.com](/?utm_source=blog-saved-newsletters-stop-sitting-unread-in-gmail&utm_medium=internal&utm_content=home).
