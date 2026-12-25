package com.readplace.android.app

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.snapshotFlow
import com.readplace.android.core.SavedPlace

data class ListScroll(val index: Int, val offset: Int) {
	companion object {
		fun to(place: SavedPlace?, articleIds: List<String>, hasHeader: Boolean): ListScroll {
			val row = articleIds.indexOf(place?.articleId)
			return if (place == null || row < 0) ListScroll(index = 0, offset = 0) else ListScroll(index = row + if (hasHeader) 1 else 0, offset = place.offset)
		}
	}
}

@Composable
fun ListPlace(listState: LazyListState, restored: ListScroll?, onRestored: () -> Unit, onMoved: (firstVisibleKey: String, offset: Int) -> Unit) {
	LaunchedEffect(restored) {
		if (restored != null) {
			listState.scrollToItem(index = restored.index, scrollOffset = restored.offset)
			onRestored()
		}
	}
	LaunchedEffect(listState, restored) {
		if (restored == null) {
			snapshotFlow { listState.layoutInfo.visibleItemsInfo.firstOrNull()?.key to listState.firstVisibleItemScrollOffset }
				.collect { (key, offset) -> if (key is String) onMoved(key, offset) }
		}
	}
}
