---
name: hypermedia-api-design
description: Hypermedia contract between the Readplace server and every client that consumes it — the chrome and firefox extensions, the iOS and Android apps, the MCP server, and future clients. Use when adding, renaming, or removing an API capability a client consumes, when the server emits or parses Siren responses, or when any client's navigation/action flow changes.
---

# Client ↔ Server Hypermedia API Design

Clients talk to the server over a Siren (`application/vnd.siren+json`) hypermedia API; the same URLs serve browsers (`text/html`) via content negotiation. This doctrine governs **every** client surface — the chrome and firefox extensions, the iOS and Android apps, the MCP server, and any future client — so a server-side view change never forces a client redeploy. The contract is **the message format plus a stable vocabulary of action names** — not a catalogue of URLs, methods, or request shapes.

## Core Principle: The Server Owns the Protocol

A client knows exactly one URL: the entry point (`/`). From there, the server tells the client:
- Where to navigate next (`links[rel=self]`)
- What actions are possible (`actions[].name`, `.href`, `.method`, `.fields`)
- How items relate (`entities[].rel`, entity-level actions/links)

The client's job is to interpret the Siren format and follow what the server says — not to construct URLs or hard-code HTTP methods.

### References
- Server Siren types: the server module that declares the shared entity/action/link/message shapes and exports the media-type constant — grep the server for `application/vnd.siren+json`; the hit that exports it as a constant is this module
- Collection emission: the server module that assembles the collection entity — the one that stamps it with `class` `collection`/`articles` and fills `properties.pages` and `properties.tabs`; grep the server for `"collection", "articles"` — the non-test hit
- Entity emission: the server module that builds an article sub-entity with its `update-status` action — the only non-test server hit for `"update-status"`
- Status tab list: the builder that turns the status set into `tabs` entries, choosing `rel` `current` or `tab` — grep the server for `"current" : "tab"`
- Readlist list: the builder that turns the reader's readlists into `readlists` entries, choosing `rel` `current` or `readlist` — grep the server for `"current" : "readlist"`
- Sort list: the builder that turns the sort orders into `sort` entries, choosing `rel` `current` or `sort` — grep the server for `"current" : "sort"`
- Content negotiation: the Siren content-negotiation predicate — the one call to Express's `req.accepts(...)` made with the Siren media type; grep the server for `.accepts(`
- Client implementations: see [Per-Client Implementations](references/client-conformance.md#per-client-implementations)

## Content Negotiation, Not Parallel APIs

One URL per capability serves both the browser (HTML) and a programmatic client (Siren) based on `Accept`. Do not add a `/api/*` tree or version prefix — that creates two independent evolutions of the same concept.

- `GET /` with `Accept: application/vnd.siren+json` → `200` with the reader's collection; its `self` names `/queue` (the Siren entry point)
- `GET /` with `Accept: text/html` → home page
- Branch on the Siren content-negotiation predicate (see [References](#references)), then emit from the same domain data

Siren clients are external: the extensions, the iOS and Android apps, the MCP server and third parties. Pages this server renders are HTML and htmx clients of the same URLs, never Siren clients, so "no parallel JSON API" is never a reason for browser script to ask for Siren; see the web skill's [Browser code is an HTML client](../web/references/server-side-rendering.md#browser-code-is-an-html-client-never-a-siren-client).

The entry point answers rather than redirects because some HTTP stacks drop `Authorization` on a redirect (Obsidian mobile's `requestUrl`, .NET, PowerShell; the native iOS app keeps it). Clients still learn `/queue` only from links, so renaming it stays a server-internal change.

[An Article's Markdown Is Its `read` Link, Negotiated](references/markdown-read-link.md) — read when changing how an article's Markdown is served or how a client reads it.

## What a Client Must Know vs Discover

| Must know (client code) | Must discover (from server response) |
|---|---|
| Entry point URL (`/`) | Resource URLs (`/queue`, `/queue/:id/status`) |
| Siren media type | HTTP methods |
| Action names it supports (`save-article`, `update-status`, `search`) | Field names and types per action |
| Field semantics for those names (`url`, `status`, `label`, `readlists`) | Pagination / sort / filter links (`next`, `prev`, `self`) |
| Link `rel`s it supports (`self`, `read`) | Entity URLs for reading or status changes |
| Markdown media type (`text/markdown`) and the frontmatter keys it reads, for a client that uses an article's Markdown | Where that Markdown lives: the article's `read` link `href` |
| The article's `processing` property and its keys, for a client that shows background work | Whether an item is in flight, its label and estimate, and where and when to fetch its next representation |
| The article's `contentState` property and its three values (`available`, `processing`, `unavailable`), for a client that keeps articles offline | Whether an item has readable content, from the same classification that decides `processing`; the HTML card and reader page carry it as `data-content-state` |
| The `next` link's class `offline-prefetch`, for a client that downloads a readlist for offline reading | Which listing pages that download loads as a prefetch, and so how many it lets resolve; the HTML pagination link carries it as `data-offline-prefetch` |
| The `x-readplace-storefront` request header and `readplace_storefront` cookie (an App Store storefront's three-letter code), for a client installed from an app store | Which model-written text the responses leave out for that storefront (see CLAUDE.md's China mainland rule) |
| The `x-readplace-home-readlist: 1` request header, for a client that follows the reader's chosen home | Where the `home` link points: the reader's chosen home instead of Hand Picked. The shown readlist's name is the `properties.browseReadlists` entry with `rel` `current`, with or without the header |

Anything in the right column that the client hard-codes is a future breaking change waiting to happen.

## Action Names Are the Contract — Name Them Well

Action names are the one thing both sides must agree on by name. Treat them like a [published interface](https://martinfowler.com/bliki/PublishedInterface.html): stable, capability-focused, not domain-specific.

| Avoid | Prefer | Reason |
|---|---|---|
| `filter-by-status` | `search` | A narrower name promises less than the action delivers; once `url`/`page`/`order` join the fields, the name lies |
| `list-unread` | `search` + `status: "unread"` field | Capability vs. domain state |
| `mark-done` | `update-status` | Domain states change; capabilities don't |
| `get-article-by-id` | (use the entity's `self` link) | URLs aren't actions |

Renaming an action is a breaking change — both sides must ship together. Renaming a property inside `properties` is also a breaking change for any client that reads it. Adding a new action or a new property is not.

## Evolvability Rules

| Change | Breaking? | Notes |
|---|---|---|
| Add a new `action` | No | A *titled* action renders as a generic control; a *title-less* one the client doesn't recognise is a machine capability it skips (see **Label**) |
| Add a new `field` to an existing action | Potentially | Safe if optional server-side; breaking if required |
| Add a new `link` `rel` | No | Clients only follow `rel`s they understand |
| Add a new property to `entities[].properties` | No | Extra properties are ignored |
| Rename an action | **Yes** | Action name is the contract |
| Rename a field a client must author the value for (`search`'s `url`) | **Yes** | A bespoke handler hardcodes the name to supply the value, and the invoker, which looks each declared field up by name in the handler-supplied values, then misses **silently** — the request goes out without that input rather than erroring |
| Rename a field the server carries a `value` for (`update-status`'s `status`) | No | The generic invoker copies the declared `name`/`value` pair verbatim; no client ever knows the name |
| Remove a field with no server `value` that no first-party client authors (`search`'s `order`) | **Yes** once `/developers` publishes it | Our own clients never supply it, but the public docs tell clients we don't control to author it, so one may depend on it |
| Rename a property in `properties` that clients read | **Yes** | Treat known property names as the contract |
| Change an action's `method` | No | Client follows what the server declares |
| Change an action's `href` | No | Same reason, bounded by discovery freshness: a warm client may still hold the old `href` until its cached representation expires, and the re-discover-and-retry rule in [Client Conformance](references/client-conformance.md#client-conformance) closes that window |
| Change the URL structure of the site | No | As long as entry point and self-links stay consistent |

When a breaking change is necessary, add the new capability alongside the old one, wait for clients to migrate, then remove the old. Versioned URLs (`/v2/queue`) are banned — they are a symptom of an API that doesn't evolve via the message format.

[Server-owned state](references/server-owned-state.md) — read when a client keeps state, fills a form, shows a server message, or shows pagination, infinite scroll, status tabs, readlists, a count, a sort or an item's background processing.

## Entity-Level vs Collection-Level Actions

| Action scope | Where it lives | Example |
|---|---|---|
| Collection-level | `entity.actions` on the collection | `save-article`, `search`, `create-readlist`, `rename-readlist`, `delete-readlist`, `pin-readlist`, `unpin-readlist` |
| Entity-level | `entities[].actions` | `update-status`, `add-to-readlist`, `remove-from-readlist` |

A client binds both levels: collection-level actions (e.g. `save-article`, `search`) and the per-entity actions on each item (e.g. `update-status`). Put an action at the level where it makes sense — "mark this article read" belongs on the article entity, not the collection. Readlist actions split the same way: a readlist's own create, rename, delete and pin ride its collection, and filing or removing one article rides that article.

[Rendering & Invoking Affordances](references/client-rendering.md) — read when a client renders or invokes an affordance; it ends with the anti-patterns.

[Client Conformance](references/client-conformance.md) — read when building or changing a client; it ends with the per-client implementation notes.

## Every API Change Ships Its Public Release

The API Readplace's own clients use is the same API third-party integrations build on: the public developer docs at `https://readplace.com/developers` describe it to them. A change to that API made for any client — an action, field, property, link `rel`, status, error code, limit, header or Markdown frontmatter key added, changed or removed — **MUST** ship with its public release on `/developers` in the same change. An integrator can only discover what the docs and the responses tell them; an undocumented capability is one they cannot rely on, and an undocumented change is one that breaks them without warning.

| Change | What `/developers` must say |
|---|---|
| New action, field, property, `rel` or frontmatter key | What it is, where it appears, what its values mean |
| Changed behaviour, status, error code or limit | The new behaviour, replacing the old sentence |
| Removed or deprecated | That it is going, and what replaces it |
| Something only Readplace's own apps should use | That integrators skip it, as the page already says for its other own-app links |

The developers page's route test pins what the page says, so the release is reviewed with the code that motivates it.

## Checklist — Adding a New Capability to the API

1. **Name the action as a capability**, not a domain fact. Check the Evolvability table before picking a name.
2. **Emit the capability on the server** — Siren: an action in the collection emitter (collection-level) or the article-entity emitter (entity-level) — both anchored under [References](#references) — with its `fields` declared as Siren field types; MCP: a tool in the tool catalogue, with its `inputSchema`, following the [MCP skill](../mcp/SKILL.md).
3. **Implement the route handler** behind the Siren content-negotiation predicate; return `303` for mutations that should land the client back on a collection.
4. **Add a handler for the action name on each client** that should expose the capability — see [Per-Client Implementations](references/client-conformance.md#per-client-implementations).
5. **Publish it on `/developers`** — see [Every API Change Ships Its Public Release](#every-api-change-ships-its-public-release).
6. **Test server and client independently** — server integration tests, plus each client's own tests. The contract surface (action name + fields + method + response class) is what both sides pin down.
