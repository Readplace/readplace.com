import { brandMarkSvg } from "./brand-mark";

export const NAV_TEMPLATE = `  <header class="header{{#if transparent}} header--transparent{{/if}}">
		<div class="header__content">
			<div class="header__start">
				<a href="{{track '/' source='header' content='brand' term=clickSurface}}" class="header__brand">${brandMarkSvg({ className: "header__brand-icon" })}<span class="header__brand-text">Read<span class="header__brand-mark">place</span></span></a>
			</div>
			<nav class="nav" aria-label="{{t "nav.main"}}">
				<details class="nav__disclosure">
				<summary class="nav__toggle" aria-label="{{t "nav.toggle"}}">
					<span class="nav__toggle-icon nav__toggle-icon--open">{{icon "menu"}}</span>
					<span class="nav__toggle-icon nav__toggle-icon--close">{{icon "x"}}</span>
				</summary>
				<div id="nav-menu" class="nav__menu" data-test-nav-variant="{{navVariant}}">
					{{#*inline "navItems"}}
					{{#each items}}
					<li{{#each locks}} data-test-nav-item="{{key}}"{{/each}}>
						{{#each links}}
						<form method="{{method}}" action="{{href}}">
							<input type="hidden" name="utm_source" value="{{trackSource}}">
							<input type="hidden" name="utm_medium" value="internal">
							{{#if scope}}<input type="hidden" name="scope" value="{{scope}}">{{/if}}
							<input type="hidden" name="utm_content" value="{{trackContent}}">
							{{#if trackTerm}}<input type="hidden" name="utm_term" value="{{trackTerm}}">{{/if}}
							<button type="submit" class="{{linkClass}}"{{#if ariaCurrent}} aria-current="{{ariaCurrent}}"{{/if}} data-test-nav-item="{{key}}"><span class="nav__icon-wrap"><span class="nav__icon">{{icon iconName variant=iconVariant}}</span></span><span class="nav__label">{{label}}</span></button>
						</form>
						{{/each}}
						{{#each locks}}{{{html}}}{{/each}}
					</li>
					{{/each}}
					{{/inline}}
					{{#*inline "identity"}}
					<span class="nav__avatar" aria-hidden="true">{{userMenu.initials}}</span>
					<span class="nav__user-name" data-test-nav-user-name>{{userMenu.name}}</span>
					{{/inline}}
					{{#each navGroups}}
					<div class="nav__group nav__group--{{key}}" data-test-nav-group="{{key}}">
						{{#if userMenu}}
						<details class="nav__user" data-test-nav-user>
							<summary class="nav__user-summary" aria-label="{{userMenu.ariaLabel}}">
								{{> identity}}
								<span class="nav__user-chevron" aria-hidden="true">{{icon "chevron-down"}}</span>
							</summary>
							<ul class="nav__list nav__user-menu">
								<li class="nav__user-identity" data-test-nav-user-identity>
									{{> identity}}
								</li>
								{{> navItems items=items}}
							</ul>
						</details>
						{{else}}
						<span class="nav__group-label">{{label}}</span>
						<ul class="nav__list">
							{{> navItems items=items}}
						</ul>
						{{/if}}
					</div>
					{{/each}}
				</div>
				</details>
			</nav>
		</div>
	</header>
`;
