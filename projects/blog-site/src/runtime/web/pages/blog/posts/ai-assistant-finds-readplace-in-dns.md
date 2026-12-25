---
title: "Your AI Assistant Finds Readplace in DNS"
description: "Readplace publishes agent-discovery records in DNS, so an AI assistant can find your readlist's tools the same way a browser finds the site. Readplace signs the zone with DNSSEC, so the agent trusts the answer it gets back."
excerpt: "DNS can tell an AI assistant where Readplace keeps its tools before any page loads."
tldr: "Readplace now answers a question in DNS that AI agents used to guess at: where do my reading tools live? Two records under `_agents.readplace.com` point an assistant to the front door and to the save tool. An agent that reads them lands in the right place without guessing the address. Readplace signs the zone with DNSSEC, so the agent gets an answer it can verify rather than a forged one. Claude, ChatGPT and Perplexity still need you to connect Readplace once before they can save an article for you."
slug: "ai-assistant-finds-readplace-in-dns"
date: "2026-06-19"
lastModified: "2026-12-25"
author: "Fayner Brack"
keywords: "AI agent discovery, DNS-AID, DNS for AI discovery, SVCB record, MCP server discovery, read it later AI agent, agent discovery DNS, DNSSEC, find API from DNS, AI assistant reading list"
---

You tell your AI assistant to save an article for later. First it has to find the right service. Most apps make the assistant guess, or make you paste an address and copy a key by hand. Readplace now answers that question in DNS, the same system that turns a web address into a server.

## A phone book entry for agents

Every time you open a site, your computer asks DNS for its address. DNS is the web's phone book. Readplace adds two extra entries to its own listing, under a name set aside for agents: `_agents.readplace.com`.

The first record, `_index`, sends an agent to the apex. There it reads the discovery files: the OAuth login, the docs written for machines, and the skills index. The second record, `_mcp`, sends the agent to the MCP endpoint, where it picks up the tools to save a link and list your readlist. An agent that reads these records arrives at the right place without guessing the address.

## Why DNS and not just a link

Readplace already points agents to its docs in an HTTP header on every page of its main app. That works once an agent has the page open. DNS works one step earlier. An assistant can ask DNS where Readplace keeps its tools before it loads a single byte of the site. The answer comes back in a few hundred bytes, so the assistant skips a round of trial and error.

## An answer the agent can trust

A phone book helps only if no one tampers with the entries. Readplace signs its DNS zone with DNSSEC. A signed zone lets a resolver check two things: the answer came from Readplace, and it reached the agent unchanged. So when your assistant asks where to save your reading, it gets a reply it can verify, not one a stranger forged to point somewhere else.

This matters for a read-it-later app. The agent is about to act on your account. A trustworthy answer at the discovery step keeps your saved articles going to your readlist and nowhere else.

## What this means for your reading

You use Claude, ChatGPT, or another assistant, and you want it to reach your saved articles and act on them. The less setup that takes, the more often you actually do it. With these records in place, an agent that looks in DNS can find Readplace on its own. In Claude, ChatGPT and Perplexity you still [connect Readplace once](https://readplace.com/mcp) and approve it through OAuth, then the assistant saves a page to your readlist inside the chat. You stop copying links between apps.

This builds on two things Readplace shipped already. Your assistant can [save articles through the MCP server](/blog/save-articles-with-your-ai-assistant?utm_source=blog-ai-assistant-finds-readplace-in-dns&utm_medium=internal&utm_content=post-save-articles-with-your-ai-assistant), and it reads the [discovery files](/blog/ai-agents-discover-readplace?utm_source=blog-ai-assistant-finds-readplace-in-dns&utm_medium=internal&utm_content=post-ai-agents-discover-readplace) that describe the API in plain text. The DNS records put those same tools one step closer, so the agent reaches them before it ever opens the site.

Connect your assistant once, then ask it to save your next article. [Install the browser extension](https://readplace.com/install) or start at [readplace.com](/?utm_source=blog-ai-assistant-finds-readplace-in-dns&utm_medium=internal&utm_content=home).
