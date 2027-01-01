export const FOOTER_TEMPLATE = `  <footer class="footer">
		<div class="footer__content">
			<ul class="footer__links">
				<li><a href="{{track '/blog' source='footer' content='blog' term=clickSurface}}" class="footer__link">{{t "footer.blog"}}</a></li>
				<li><a href="{{track '/upload' source='footer' content='upload' term=clickSurface}}" class="footer__link">{{t "footer.upload"}}</a></li>
				<li><a href="{{track '/privacy' source='footer' content='privacy' term=clickSurface}}" class="footer__link">{{t "footer.privacy"}}</a></li>
				<li><a href="{{track '/terms' source='footer' content='terms' term=clickSurface}}" class="footer__link">{{t "footer.terms"}}</a></li>
			</ul>
			{{#if locales.length}}<nav aria-label="{{t "localeChoice.label"}}" data-test-footer-locales><ul class="footer__links">{{#each locales}}<li><a href="{{href}}" class="footer__link" lang="{{code}}" hreflang="{{code}}"{{#if current}} aria-current="true"{{/if}}>{{ownName}}</a></li>{{/each}}</ul></nav>{{/if}}
			<p class="footer__copyright">{{t "footer.copyright" year=year}}</p>
		</div>
	</footer>
`;
