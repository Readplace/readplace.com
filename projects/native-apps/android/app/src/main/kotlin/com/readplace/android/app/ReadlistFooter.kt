package com.readplace.android.app

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

data class FooterIdentity(val nextHref: String?, val settles: Int)

@Composable
fun ReadlistFooter(identity: FooterIdentity, onLoadMore: suspend () -> Unit) {
	Box(
		modifier = Modifier
			.fillMaxWidth()
			.padding(16.dp),
		contentAlignment = Alignment.Center,
	) {
		CircularProgressIndicator()
	}
	LaunchedEffect(identity) { onLoadMore() }
}
