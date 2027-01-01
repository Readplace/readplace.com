const WRITTEN_WITHOUT_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const words = new Intl.Segmenter("ja", { granularity: "word" });

export function countReadingWords(text: string): number {
	return Array.from(text.matchAll(/\S+/g)).reduce((total, { 0: run }) => total + wordsInRun(run), 0);
}

function wordsInRun(run: string): number {
	if (!WRITTEN_WITHOUT_SPACES.test(run)) return 1;
	return Array.from(words.segment(run)).filter((segment) => segment.isWordLike).length;
}
