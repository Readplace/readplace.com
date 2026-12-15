export const NEWSLETTER_SAVE_FILTER = {
	expression: "attribute_exists(emailSenders) OR provenance.#kind = :email",
	names: { "#kind": "kind" },
	values: { ":email": "email" },
} as const;
