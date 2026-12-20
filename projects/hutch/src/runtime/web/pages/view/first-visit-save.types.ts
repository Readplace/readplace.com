import type { Request, Response } from "express";
import type { AllowanceNotice } from "@packages/domain/rate-limit";
import type { GlobalArticleData } from "@packages/provider-contracts/article-store";

export type FirstVisitSave =
	| { kind: "proceed"; articleUrl: string; existing: GlobalArticleData | null; notice?: AllowanceNotice }
	| { kind: "crawl-limited"; retryAfterSeconds: number }
	| { kind: "signed-in-limited"; retryAfterSeconds: number }
	| { kind: "daily-save-limited"; retryAfterSeconds: number; notice?: AllowanceNotice }
	| { kind: "unresolved" }
	| { kind: "purged" };

export type SaveOnFirstVisit = (visit: {
	req: Request;
	res: Response;
	submittedUrl: string;
	articleUrl: string;
	existing: GlobalArticleData | null;
	path: string;
}) => Promise<FirstVisitSave>;
