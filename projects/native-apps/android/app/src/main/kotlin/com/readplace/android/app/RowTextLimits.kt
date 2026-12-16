package com.readplace.android.app

data class RowTextLimits(
	val titleMaxLines: Int,
	val noticeMaxLines: Int,
	val excerptMaxLines: Int,
	val metaMaxLines: Int,
	val showsThumbnail: Boolean,
) {
	companion object {
		const val LARGE_TEXT_SCALE = 1.3f

		fun of(fontScale: Float): RowTextLimits {
			val isLarge = fontScale >= LARGE_TEXT_SCALE
			return RowTextLimits(
				titleMaxLines = Int.MAX_VALUE,
				noticeMaxLines = Int.MAX_VALUE,
				excerptMaxLines = 2,
				metaMaxLines = if (isLarge) Int.MAX_VALUE else 1,
				showsThumbnail = !isLarge,
			)
		}
	}
}
