package com.readplace.android.app

import androidx.compose.foundation.layout.height
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.unit.dp
import com.readplace.android.core.SavedPlace
import com.readplace.android.testing.ComposeHostActivityRule
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class ListPlaceTest {
	@get:Rule(order = 0)
	val host = ComposeHostActivityRule()

	@get:Rule(order = 1)
	val compose = createComposeRule()

	private val ids = listOf("a1", "a2", "a3")

	@Test
	fun `the scroll counts the header`() {
		val place = SavedPlace(articleId = "a3", offset = 7)

		assertEquals(ListScroll(index = 3, offset = 7), ListScroll.to(place = place, articleIds = ids, hasHeader = true))
		assertEquals(ListScroll(index = 2, offset = 7), ListScroll.to(place = place, articleIds = ids, hasHeader = false))
	}

	@Test
	fun `an absent article scrolls to the top`() {
		val top = ListScroll(index = 0, offset = 0)

		assertEquals(top, ListScroll.to(place = SavedPlace(articleId = "a9", offset = 7), articleIds = ids, hasHeader = true))
		assertEquals(top, ListScroll.to(place = null, articleIds = ids, hasHeader = true))
	}

	@Test
	fun `a restored list reports only the place it was scrolled to`() {
		var restored by mutableStateOf<ListScroll?>(ListScroll(index = 20, offset = 5))
		val moves = mutableListOf<Pair<String, Int>>()
		compose.setContent {
			val listState = rememberLazyListState()
			ListPlace(listState = listState, restored = restored, onRestored = { restored = null }, onMoved = { key, offset -> moves += key to offset })
			LazyColumn(state = listState, modifier = Modifier.height(200.dp)) {
				items((0..99).map { "row$it" }, key = { it }) { Box(modifier = Modifier.height(40.dp)) }
			}
		}
		compose.waitForIdle()

		assertEquals(listOf("row20" to 5), moves)
	}
}
