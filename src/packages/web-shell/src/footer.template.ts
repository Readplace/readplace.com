export const FOOTER_TEMPLATE = `  <footer class="footer">
		<div class="footer__content">
			<ul class="footer__links">
				<li><a href="{{track '/blog' source='footer' content='blog' term=clickSurface}}" class="footer__link">{{t "footer.blog"}}</a></li>
				<li><a href="{{track '/upload' source='footer' content='upload' term=clickSurface}}" class="footer__link">{{t "footer.upload"}}</a></li>
				<li><a href="{{track '/privacy' source='footer' content='privacy' term=clickSurface}}" class="footer__link">{{t "footer.privacy"}}</a></li>
				<li><a href="{{track '/terms' source='footer' content='terms' term=clickSurface}}" class="footer__link">{{t "footer.terms"}}</a></li>
			</ul>
			<p class="footer__copyright">{{t "footer.copyright" year=year}}</p>
		</div>
	</footer>
`;
