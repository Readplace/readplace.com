export const EMAIL_DELIVERY_CHOICE_TEMPLATE = `<fieldset class="email-delivery-choice" data-test-email-delivery-choice>
	<legend class="form-field__label email-delivery-choice__legend">{{t "emailDeliveryChoice.whatToSave"}}</legend>
	{{#each options}}
	<label class="email-delivery-choice__option">
		<input id="{{../idPrefix}}-{{value}}" class="email-delivery-choice__radio" type="radio" name="delivery" value="{{value}}"{{#if checked}} checked{{/if}} data-email-delivery-option data-test-email-delivery-option="{{value}}">
		<span class="email-delivery-choice__text"><span class="email-delivery-choice__label">{{label}}</span><span class="email-delivery-choice__description">{{description}}</span></span>
	</label>
	{{/each}}
</fieldset>`;
