export const EXTENSION_SUGGESTION_BANNER_TEMPLATE = `<div
	id="extension-suggestion-banner"
	class="banner-bar extension-suggestion-banner"
	role="status"
	aria-live="polite"
	data-show-extension-suggestion="{{show}}"
	data-test-extension-suggestion-banner{{#if oob}} hx-swap-oob="outerHTML"{{/if}}
>
	<button
		type="button"
		class="banner-bar__close"
		data-extension-suggestion-close
		data-test-extension-suggestion-close
		aria-label="{{t "extensionSuggestionBanner.dismiss"}}"
	>
		{{icon "x"}}
	</button>
	<div class="extension-suggestion-banner__content">
		{{#if extensionInstalled}}
			<p class="extension-suggestion-banner__message" data-test-extension-suggestion-variant="installed">
				{{t "extensionSuggestionBanner.installed"}}
			</p>
		{{else}}
			<p class="extension-suggestion-banner__message" data-test-extension-suggestion-variant="not-installed">
				{{t "extensionSuggestionBanner.notInstalled" clients=clientsPhrase}}
			</p>
			<a class="btn btn--secondary btn--s extension-suggestion-banner__cta" href="{{track '/install' source='extension-suggestion-banner' content='see-ways-to-save' term=clickSurface}}" data-test-extension-suggestion-cta>{{t "extensionSuggestionBanner.cta"}}</a>
		{{/if}}
	</div>
</div>
`;
