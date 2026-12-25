---
title: "Introducing GMail integration"
description: "Connect Gmail to Readplace and point a newsletter at a readlist. Each new issue lands there summarized. The mail stays in Gmail, marked read once saved."
excerpt: "Newsletters already arriving in Gmail can feed a readlist now, with nothing re-subscribed."
tldr: "Week after week, the newsletters you chose lose to the email you didn't. Readplace now connects to Gmail: pick a sender, point it at a readlist, and each new issue lands there as one article, with a Save button beside each article it links to. A sender can save the linked articles instead, sorted out from the sponsor slots and the unsubscribe footer, or both. The subscription keeps its address, and the mail stays in Gmail, unmoved, and marked read once Readplace has saved it. The connection comes with a paid Readplace subscription, lists your senders from the sender, labels and date of each message, not the mail itself, and downloads past mail only if you ask for the unread issues of the last 30 days."
slug: "introducing-gmail-integration"
date: "2026-10-03"
lastModified: "2026-12-25"
author: "Fayner Brack"
keywords: "gmail integration, read gmail newsletters, gmail newsletter reader, save newsletters to read later, newsletter to read it later app, connect gmail to read it later, newsletter overload, gmail newsletters to readlist, readplace"
tags: ["changelog"]
banner: "Introducing GMail integration"
---

The mailbox is a machine for clearing, and a falling count is what a good day there looks like. A newsletter asks for the opposite of clearing, 20 unhurried minutes, and it arrives in the middle of the clearing anyway, between a receipt and a calendar invite.

The subscription was a decision about reading. The mailbox files it under mail to get through.

Readplace's first answer shipped in July: [an address you hand one newsletter](/blog/save-newsletter-links-to-your-readlist?utm_source=blog-introducing-gmail-integration&utm_medium=internal&utm_content=post-save-newsletter-links-to-your-readlist), so the issues skip your mail entirely. That answer stands, and it asks for a trade. Each subscription has to move to its new address through one publisher's preferences page at a time, and the subscriptions that don't get moved keep landing where they did before.

The trade is what this week removes. The newsletters already arriving in a Gmail account can now feed readlists directly, with nothing re-subscribed and nothing moved.

## One pasted address, confirmed on its own

Connecting lives under Connectors, the nav item that now holds both ways in: Newsletters from Gmail, and the July addresses as My Custom Emails. On the From Gmail page, step 1 is a Google sign-in. Step 2 is the one manual piece of the whole setup: Gmail's settings page takes [a forwarding address](/view/support.google.com/mail/answer/10957?utm_source=blog-introducing-gmail-integration&utm_medium=internal&utm_content=read-support-google-com), and the page shows the exact address to paste, with screenshots for where it goes.

Gmail responds to a new forwarding address by emailing a confirmation to that address. The address belongs to Readplace, so the confirmation is handled the moment it arrives. In the page's own words: "Readplace confirms it for you — you never need the code Gmail mentions."

After that, the rest of the feature is a menu with 2 pickers and a question in it.

## A sender becomes a readlist

Load senders, and Readplace builds the list from the mailbox itself, working back through the most recent messages, about 5,000 of them. A sender the shared catalog recognises appears under its newsletter's name, JavaScript Weekly rather than jsw@peterc.org, and a sender it doesn't know yet maps the same way. One picker takes the newsletters, the other takes the readlists, and a readlist that doesn't exist yet can be created inside the picker.

Save, and Readplace writes the filter into Gmail. New mail from that sender forwards over, and the subscription is none the wiser.

The same form asks what each issue should save, and a new mapping starts on "The issue itself". The issue lands as one article, read in the reader like any other save. Under it sits a list of the articles it links to, each with a Save button, so a link joins the readlist only when you pick it.

"The articles it links to" keeps the July behaviour. Each forwarded issue goes through the same sorting the July addresses run. A link that would unsubscribe or confirm is set aside without being opened, a pass labels what remains, and only the articles reach the readlist, crawled for a clean copy and summarized. The sponsor slots and the section menus stay behind with the email. "Both" saves the issue and its articles.

## Headers now, reading only on request

Connecting asks Google for 3 permissions. One manages Gmail settings, which is what writes the forwarding filter. Another reads message metadata, and Readplace asks only for the sender, labels and date of each message, which is what builds the sender list. Message bodies don't travel through either of those. The third lets Readplace modify your mail, which is what marks an issue read once it's saved. Google's version of that permission covers reading too, and Readplace downloads past mail only when you ask for an import.

> **To list your senders, Readplace reads who wrote to you, not what they wrote.**

A fresh mapping offers one exception, off until ticked: "Import unread messages from the last 30 days". If you didn't allow Readplace to modify your mail when you connected, ticking it goes back to Google, which asks this time about reading. The import that follows downloads only the unread mail from the sender you picked. An issue that arrives twice, once forwarded and once imported, saves once: each one is claimed by its Message-ID.

## The mail stays in Gmail

Forwarding copies. The issues keep arriving in Gmail, at the address the subscription was made with years ago. Readplace archives nothing there. Once an issue is saved, forwarded or imported, and the original is still unread, it marks the original read and labels it `imported-to-readplace`, as long as you allowed it to modify your mail.

Removing a mapping stops the forwarding for that sender and keeps what was already saved. The notice on the page commits to it: "Newsletter removed. Articles you already saved stay in your readlists."

## A month of backlog on day 1

The 30-day import makes the first mapping a fair test instead of a week of waiting. Pick the sender whose issues stack up fastest and give it a readlist of its own. Tick the import. The backlog comes back summarized, in whichever shape the mapping saves, which is an easier thing to face than a month of unread mail from the same sender.

Connecting Gmail takes an active paid Readplace subscription, and the setup itself is a sign-in and one pasted address, under [Connectors](/newsletters?utm_source=blog-introducing-gmail-integration&utm_medium=internal&utm_content=newsletters) at [readplace.com](/?utm_source=blog-introducing-gmail-integration&utm_medium=internal&utm_content=home). The next issue is coming either way. Where it lands just became a choice.
