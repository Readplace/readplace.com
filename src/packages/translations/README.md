# @packages/translations

Every user-facing string Readplace shows, one module per surface and locale. The en-US tree of a surface defines its shape; every other locale in `SUPPORTED_LOCALES` must carry the same keys and the same `{name}` placeholders, or the package does not compile.

- Web templates: `{{t "page.component.element" name=value}}` (registered by `@packages/web-shell`).
- TypeScript: `const { t, tPlural } = readerTranslator(surface)` from `@packages/translations/reader-locale`. It reads the reader's locale on every call, so it may be bound at module scope, but a module-level constant that calls `t()` runs once at load and freezes en-US: compute copy in a function. `translator(surface, DEFAULT_LOCALE)` is kept only for text stored and matched later (`hutch-stored`), tests and e2e expectations. The browser extension uses `extensionCopy`, which reads `navigator.languages`.
- Plurals are `{ one, other }` sub-keys chosen with `Intl.PluralRules`; values never contain HTML.
- `@packages/translations/copy-checker` reports literal copy left in a template; each web deployable's `copy.test.ts` runs it over the directories listed in its `MIGRATED_DIRECTORIES`.

## The reader's locale

- `@packages/translations/reader-locale` is Node-only, because it holds the request's locale in `node:async_hooks`. `withReaderLocale(locale, run)` runs work inside a locale; `currentReaderLocale()` and every `readerTranslator` answer `DEFAULT_LOCALE` outside one, so a missed scope shows en-US, never a blank. Never import it into a file a browser bundle reaches: client code reads `supportedLocaleOrDefault(document.documentElement.lang)` from `@packages/translations/locale`.
- Each deployable negotiates the locale per request: the account's stored choice or the signed-out `readplace_locale` cookie, then `Accept-Language`, then `DEFAULT_LOCALE`. Email entry functions take a required `locale`, read from the recipient row or `DEFAULT_LOCALE`, because no request names the reader.
- Pricing renders the same in every locale.

## Adding a locale

1. Add its tag to `SUPPORTED_LOCALES`, after `DEFAULT_LOCALE`, which stays first.
2. A spelling variant of English goes in `SPELLING_VARIANTS`. Each surface's `otherLocales` gets an `{locale}.ts` of `LocaleOverrides` where a key differs, or `{}`; overrides merge over en-US. It gets a test like `en-au-spelling.test.ts`.
3. Any other locale is a full translation: an `{locale}.ts` of `FullTranslation` beside every `en-US.ts`, holding every key and the same `{name}` placeholders. Record each surface's English hash in `translated-from.test.ts`. When that test fails, read `git log --patch` for the `en-US.ts` it names, retranslate what changed, then record the new hash.
4. Set `localeChoice.ownName` in its shell file to the language's own name: the language lists show it.
5. Add the locale to the iOS String Catalog and the Android `values-<lang>-r<REGION>/` resources where a native string differs.

## Surfaces

| Surface | Purpose |
|---|---|
| common | Words every web surface shares: the names of the client apps that save to Readplace |
| shell | The web shell every Readplace site renders around its pages: navigation, footer, banners, toast, confirm popover, offline indicator, pagination, copy buttons, the account-locked page, pricing, local-time words and the labels of a page's Markdown version |
| hutch-auth | Readplace sign-in: login, signup, password reset and change, OAuth consent, onboarding and the messages the auth middleware shows |
| hutch-readlist | The reading list: the queue, readlists, filters, article cards, their actions and alerts |
| hutch-reader | Reading an article: the view and reader pages, save page, article-body slots, the offline reader and EPUB front matter |
| hutch-account | The account pages: profile, plans, billing, sessions and account deletion |
| hutch-integrations | Getting links in and out: the import review, export, install pages, Gmail newsletters, the MCP connect page and the developers page |
| hutch-emails | Every email Readplace sends: subjects, paragraphs and calls to action for transactional, digest, export and notice emails |
| hutch-api | What the API hands a client to render: Siren action and link titles, message bodies, API error messages and the slogans the apps' sign-in screens rotate through; a client skips an action with no title, so none may be empty |
| hutch-stored | Sentences written to storage at the storage locale and read back later: Gmail discovery failure messages, Gmail filter failure details, article host stubs, audio and book failure notices, the starter readlist label and the default name of an upload that has none |
| inbox | The inbox site's pages and components |
| blog-site | The blog site's chrome around its posts: index, post layout and navigation (posts themselves are not translated) |
| web-embed | The embeddable save widget other sites place on their pages |
| browser-extension | The Chrome and Firefox extension: popup, notifications, context menus and save-all-tabs |
| ios-catalog | Every user-facing string of the iOS app and its share extension, in the one String Catalog both targets bundle |
| android-strings | Every user-facing string of the Android app, as Android string and plural resources |

The `android-strings` catalog is the Android app's own `app/src/main/res/values/strings.xml`, maintained by hand: en-US lives in the default `values/` directory.
