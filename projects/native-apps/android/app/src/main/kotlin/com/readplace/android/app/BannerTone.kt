package com.readplace.android.app

import androidx.compose.ui.graphics.Color
import com.readplace.android.core.TranslationKey
import com.readplace.android.core.Translations

enum class BannerTone {
	OFFLINE,
	ERROR,
	WARNING,
	;

	fun fill(colors: BrandColors): Color =
		when (this) {
			OFFLINE -> colors.secondary
			ERROR -> ERROR_FILL
			WARNING -> colors.secondary
		}

	fun ink(colors: BrandColors): Color = if (this == ERROR) Color.White else colors.textPrimary

	fun backdrop(colors: BrandColors): Color = if (this == ERROR) Color.Transparent else colors.surface

	companion object {
		fun ofError(errorText: String, translations: Translations): BannerTone =
			if (errorText == translations.text(TranslationKey.OFFLINE_BANNER)) OFFLINE else ERROR
	}
}
