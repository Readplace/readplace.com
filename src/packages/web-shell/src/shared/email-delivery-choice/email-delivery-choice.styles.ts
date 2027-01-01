export const EMAIL_DELIVERY_CHOICE_STYLES = `
.email-delivery-choice {
	min-width: 0;
	margin: 0 0 20px;
	padding: 0;
	border: 0;
}

.email-delivery-choice__legend {
	margin-bottom: 8px;
	padding: 0;
}

.email-delivery-choice__option {
	display: flex;
	align-items: flex-start;
	gap: 8px;
	cursor: pointer;
}

.email-delivery-choice__option + .email-delivery-choice__option {
	margin-top: 10px;
}

.email-delivery-choice__radio {
	flex: none;
	width: 1.125rem;
	height: 1.125rem;
	margin: 2px 0 0;
	accent-color: var(--primary);
}

.email-delivery-choice__text {
	display: flex;
	flex-direction: column;
	gap: 2px;
	font-size: var(--text-sm);
	line-height: 1.55;
}

.email-delivery-choice__label {
	font-weight: 500;
	color: var(--foreground);
}

.email-delivery-choice__description {
	text-wrap: pretty;
	color: var(--muted-foreground);
}
`;
