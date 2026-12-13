import { type ReadlistSlug, DEFAULT_READLIST } from "@packages/domain/readlist";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { render, renderConfirmPopover, withInternalTracking } from "@packages/web-shell";

const { t } = readerTranslator(hutchReadlist);

export function readlistDeleteConfirmPopoverId(readlist: ReadlistSlug): string {
	return `readlist-remove-confirm-${readlist}`;
}

export interface ReadlistDeleteDestination {
	slug: ReadlistSlug;
	label: string;
}

interface ReadlistDeleteQuestion {
	title: string;
	body: string;
	actionsTemplate: string;
}

const PLAIN_ACTIONS_TEMPLATE = `<form class="confirm-popover__actions confirm-popover__buttons" method="POST" action="{{url}}" hx-boost="true" hx-target="main" hx-select="main" hx-swap="outerHTML show:none">
	<button class="btn btn--neutral" type="button" popovertarget="{{popoverId}}" popovertargetaction="hide" data-test-action="readlist-delete-cancel">{{t "popover.cancel"}}</button>
	<button class="btn btn--primary" type="submit" data-test-action="readlist-delete-confirm" autofocus>{{t "readlistDeleteConfirm.submit"}}</button>
</form>`;

const MOVE_OR_DELETE_ACTIONS_TEMPLATE = `<form class="confirm-popover__actions readlist-migrate" method="POST" action="{{url}}" hx-boost="true" hx-target="main" hx-select="main" hx-swap="outerHTML show:none">
	<div class="form-field">
		<label class="form-field__label" for="{{selectId}}">{{t "readlistDeleteConfirm.moveTo"}}</label>
		<div class="form-input form-input--within form-input--select">
			<select class="form-input__control" id="{{selectId}}" name="migrate_to" data-test-migrate-select>
				{{#each destinations}}
				<option value="{{slug}}" data-test-migrate-target="{{slug}}">{{label}}</option>
				{{/each}}
				<option value="">{{t "readlistDeleteConfirm.nowhere"}}</option>
			</select>
			<span class="form-input__chevron">{{icon "chevron-down"}}</span>
		</div>
	</div>
	<div class="confirm-popover__buttons">
		<button class="btn btn--neutral" type="button" popovertarget="{{popoverId}}" popovertargetaction="hide" data-test-action="readlist-delete-cancel">{{t "popover.cancel"}}</button>
		<button class="btn btn--primary" type="submit" data-test-action="readlist-delete-confirm" autofocus>{{t "readlistDeleteConfirm.submit"}}</button>
	</div>
</form>`;

function plainQuestion(): ReadlistDeleteQuestion {
	return {
		title: t("readlistDeleteConfirm.plain.title"),
		body: t("readlistDeleteConfirm.plain.body", { all: DEFAULT_READLIST.label }),
		actionsTemplate: PLAIN_ACTIONS_TEMPLATE,
	};
}

function moveOrDeleteQuestion(): ReadlistDeleteQuestion {
	return {
		title: t("readlistDeleteConfirm.moveOrDelete.title"),
		body: t("readlistDeleteConfirm.moveOrDelete.body"),
		actionsTemplate: MOVE_OR_DELETE_ACTIONS_TEMPLATE,
	};
}

export function renderReadlistDeleteConfirm(input: {
	slug: ReadlistSlug;
	url: string;
	label: string;
	destinations: readonly ReadlistDeleteDestination[];
	holdsArticles: boolean;
	illustrationHtml: string;
}): string {
	const popoverId = readlistDeleteConfirmPopoverId(input.slug);
	const question =
		input.holdsArticles && input.destinations.length > 0 ? moveOrDeleteQuestion() : plainQuestion();
	return renderConfirmPopover({
		id: popoverId,
		key: "readlist-delete",
		subject: input.slug,
		title: question.title,
		body: question.body,
		lead: t("readlistDeleteConfirm.lead", { label: input.label }),
		illustrationHtml: input.illustrationHtml,
		actionsHtml: render(question.actionsTemplate, {
			url: withInternalTracking(input.url, {
				source: "queue-nav",
				content: "queue-delete",
			}),
			popoverId,
			selectId: `${popoverId}-destination`,
			destinations: input.destinations,
		}),
	});
}
