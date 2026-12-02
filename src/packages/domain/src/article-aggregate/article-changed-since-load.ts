export class ArticleChangedSinceLoadError extends Error {
	constructor() {
		super("the article row changed between the load and this guarded save");
		this.name = "ArticleChangedSinceLoadError";
	}
}
