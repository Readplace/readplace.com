const PICK_FIELD = "input[data-prepare-pick]";

export function initPreparePick(document: Document): void {
	const view = document.defaultView;
	if (!view) return;
	const pending = new WeakMap<HTMLFormElement, { url: string }>();

	function forget(field: HTMLInputElement): void {
		if (field.form) pending.delete(field.form);
		field.value = "";
		delete field.dataset.pickRetryUrl;
	}

	view.addEventListener("pageshow", event => {
		if (event.persisted) document.querySelectorAll<HTMLInputElement>(PICK_FIELD).forEach(forget);
	});
	document.addEventListener("input", event => {
		const input = event.target;
		if (!(input instanceof view.HTMLInputElement)) return;
		if (input.name === "url") {
			const field = input.form?.querySelector<HTMLInputElement>(PICK_FIELD);
			if (field) forget(field);
		} else if (input.name === "add-article-mode" && input.value === "file") {
			input.closest("[popover]")?.querySelectorAll<HTMLInputElement>(PICK_FIELD).forEach(forget);
		}
	});
	document.addEventListener("reset", event => {
		if (event.target instanceof view.HTMLFormElement) event.target.querySelectorAll<HTMLInputElement>(PICK_FIELD).forEach(forget);
	});
	document.addEventListener("beforetoggle", event => {
		if (event.newState === "closed" && event.target instanceof view.HTMLElement) {
			event.target.querySelectorAll<HTMLInputElement>(PICK_FIELD).forEach(forget);
		}
	}, true);
	document.addEventListener("toggle", event => {
		if (event.target instanceof view.HTMLDetailsElement && !event.target.open) {
			event.target.querySelectorAll<HTMLInputElement>(PICK_FIELD).forEach(forget);
		}
	}, true);

	document.addEventListener("submit", async event => {
		const form = event.target;
		if (!(form instanceof view.HTMLFormElement)) return;
		const field = form.querySelector<HTMLInputElement>(PICK_FIELD);
		const lookup = field?.dataset.preparePick;
		const article = form.querySelector<HTMLInputElement>("input[name=url]");
		const url = article?.value;
		if (!field || !lookup || !url || field.dataset.pickRetryUrl === url) return;

		event.preventDefault();
		event.stopImmediatePropagation();
		if (pending.get(form)?.url === url) return;
		const observation = { url };
		pending.set(form, observation);
		const target = new URL(lookup, document.baseURI);
		target.searchParams.set("url", url);
		let gesture: string;
		try {
			const response = await view.fetch(target, { headers: { Accept: "text/plain" } });
			gesture = response.headers.get("X-Readplace-Pick-Gesture") ?? "";
		} catch {
			gesture = "";
		}
		if (pending.get(form) !== observation) return;
		pending.delete(form);
		if (article.value !== url || !form.isConnected || (event.submitter && !event.submitter.isConnected)) return;
		field.value = gesture;
		field.dataset.pickRetryUrl = url;
		form.requestSubmit(event.submitter ?? undefined);
	}, true);
}
