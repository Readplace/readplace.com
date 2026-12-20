import type { Request } from "express";
import Handlebars from "handlebars";
import type { AllowanceNotice } from "@packages/domain/rate-limit";
import { dailySaveNotice } from "../pages/readlist/daily-save-notice";
import { type SirenEntity, sirenWarning } from "./siren";

export function withSaveAllowance(req: Request, notice: AllowanceNotice | undefined, entity: SirenEntity): SirenEntity {
	if (!notice) return entity;
	const { text, link } = dailySaveNotice(req, notice);
	const properties = entity.properties;
	// Shipped share targets classify any messages array on a coded refusal
	// as an account block, which also changes how queued captures are retried.
	if (properties && typeof properties.code === "string") {
		properties.message = text;
	} else {
		const messages = properties?.messages;
		entity.properties = { ...properties, messages: [
			...(Array.isArray(messages) ? messages : []),
			sirenWarning(Handlebars.Utils.escapeExpression(text)),
		] };
	}
	if (link) entity.links = [...(entity.links ?? []), { rel: ["related"], ...link }];
	return entity;
}
