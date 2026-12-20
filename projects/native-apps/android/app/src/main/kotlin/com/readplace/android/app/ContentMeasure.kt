package com.readplace.android.app

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.widthIn
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

enum class ContentMeasure(val maxWidth: Dp) {
	READING(680.dp),
	FORM(480.dp),
}

fun Modifier.contentMeasure(measure: ContentMeasure, gutter: Dp): Modifier =
	widthIn(max = measure.maxWidth + gutter * 2).fillMaxWidth()
