import type { SubscribePlansSource } from "@packages/provider-contracts/hosted-checkout";
import {
	type BillingPlan,
	DEFAULT_BILLING_PLAN,
} from "@packages/provider-contracts/subscription-providers";
import type { EffectiveAccess } from "@packages/subscription-access";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchAccount } from "@packages/translations/hutch-account";
import {
	type PricingPanel,
	pricingPanels,
	render,
	renderConfirmPopover,
	statedPricingPanels,
	withInternalTracking,
} from "@packages/web-shell";

import { ACCOUNT_SUBSCRIBE_URL } from "../../pages/account/account.url";
import { savesStayStatement } from "../../price-statement";

export { SUBSCRIBE_PLANS_STYLES } from "./subscribe-plans.styles";

export const SUBSCRIBE_PLANS_POPOVER_ID = "subscribe-plans";

const { t } = readerTranslator(hutchAccount);

interface SubscribePlanRow {
	key: BillingPlan;
	name: string;
	monthlyDisplay: string;
	dueTodayLine: string;
	planClass: string;
	badges: readonly { label: string }[];
}

const SUBSCRIBE_PLANS_FORM_TEMPLATE = `<form class="confirm-popover__actions subscribe-plans__form" method="POST" action="{{action}}" hx-boost="true" hx-target="main" hx-select="main" hx-swap="outerHTML show:none" data-test-form="subscribe-plans">
	<fieldset class="subscribe-plans__plans" aria-labelledby="{{labelledBy}}">
		{{#each plans}}
		<label class="{{planClass}}" data-test-plan="{{key}}">
			{{#each badges}}
			<span class="chip chip--tab subscribe-plans__badge" data-test-plan-badge>{{label}}</span>
			{{/each}}
			<span class="subscribe-plans__row">
				<input class="form-choice" type="radio" name="plan" value="{{key}}"{{#if checked}} checked{{/if}}>
				<span class="subscribe-plans__text">
					<span class="subscribe-plans__name">{{name}}</span>
					<span class="subscribe-plans__billed">{{dueTodayLine}}</span>
				</span>
				<span class="subscribe-plans__price">{{monthlyDisplay}}<span class="subscribe-plans__cadence">{{t "subscribePlans.cadence"}}</span></span>
			</span>
		</label>
		{{/each}}
	</fieldset>
	<div class="confirm-popover__buttons subscribe-plans__buttons">
		{{#each dismissControls}}
		<button class="btn btn--neutral" type="button" popovertarget="{{popoverId}}" popovertargetaction="hide" data-test-action="subscribe-plans-dismiss">{{t "subscribePlans.cancel"}}</button>
		{{/each}}
		<button class="btn btn--primary" type="submit"{{#if commitAutofocus}} autofocus{{/if}} data-test-action="subscribe-plans-submit">{{t "subscribePlans.submit"}}</button>
	</div>
</form>`;

type SubscribePlansSurface = "popover" | "inline";

interface SubscribePlansSurfaceControls {
	dismissControls: readonly { popoverId: string }[];
	commitAutofocus: boolean;
	plans: readonly SubscribePlanRow[];
}

function toSubscribePlanRow(panel: PricingPanel): SubscribePlanRow {
	return {
		key: panel.key,
		name: panel.name,
		monthlyDisplay: panel.monthlyDisplay,
		dueTodayLine: panel.dueTodayLine,
		planClass: panel.featured
			? "subscribe-plans__plan subscribe-plans__plan--featured"
			: "subscribe-plans__plan",
		badges: panel.badge === undefined ? [] : [{ label: panel.badge }],
	};
}

function featuredFirst(panels: readonly PricingPanel[]): readonly SubscribePlanRow[] {
	return [...panels.filter((panel) => panel.featured), ...panels.filter((panel) => !panel.featured)].map(
		toSubscribePlanRow,
	);
}

function surfaceControls(surface: SubscribePlansSurface): SubscribePlansSurfaceControls {
	const controls = {
		popover: {
			dismissControls: [{ popoverId: SUBSCRIBE_PLANS_POPOVER_ID }],
			commitAutofocus: true,
			plans: featuredFirst(statedPricingPanels()),
		},
		inline: { dismissControls: [], commitAutofocus: false, plans: featuredFirst(pricingPanels()) },
	} satisfies Record<SubscribePlansSurface, SubscribePlansSurfaceControls>;
	return controls[surface];
}

export function planChargedWithoutChoice(access: EffectiveAccess): BillingPlan {
	if (access.banner !== "free" || access.reason !== "subscription-cancelled") return DEFAULT_BILLING_PLAN;
	return access.plan ?? DEFAULT_BILLING_PLAN;
}

export function renderSubscribePlansForm(input: {
	source: SubscribePlansSource;
	labelledBy: string;
	surface: SubscribePlansSurface;
	checkedPlan: BillingPlan;
}): string {
	const controls = surfaceControls(input.surface);
	return render(SUBSCRIBE_PLANS_FORM_TEMPLATE, {
		action: withInternalTracking(ACCOUNT_SUBSCRIBE_URL, {
			source: input.source,
			content: "choose-plan",
		}),
		labelledBy: input.labelledBy,
		...controls,
		plans: controls.plans.map((row) => ({ ...row, checked: row.key === input.checkedPlan })),
	});
}

export function renderSubscribePlansPopover({
	source,
	checkedPlan,
}: {
	source: SubscribePlansSource;
	checkedPlan: BillingPlan;
}): string {
	return renderConfirmPopover({
		id: SUBSCRIBE_PLANS_POPOVER_ID,
		key: "subscribe-plans",
		title: t("subscribePlans.title"),
		body: t("subscribePlans.body", { savesStay: savesStayStatement() }),
		actionsHtml: renderSubscribePlansForm({
			source,
			labelledBy: `${SUBSCRIBE_PLANS_POPOVER_ID}-title`,
			surface: "popover",
			checkedPlan,
		}),
	});
}
