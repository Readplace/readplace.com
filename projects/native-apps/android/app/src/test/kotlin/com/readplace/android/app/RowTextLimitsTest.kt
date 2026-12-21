package com.readplace.android.app

import org.junit.Assert.assertEquals
import org.junit.Test

class RowTextLimitsTest {
	@Test
	fun `below large text the title and notice are whole while the meta keeps one line beside a thumbnail`() {
		assertEquals(
			listOf(RowTextLimits(Int.MAX_VALUE, Int.MAX_VALUE, 2, 1, true), RowTextLimits(Int.MAX_VALUE, Int.MAX_VALUE, 2, 1, true)),
			listOf(RowTextLimits.of(0.85f), RowTextLimits.of(1.29f)),
		)
	}

	@Test
	fun `from large text every fact wraps, the excerpt still stops at two lines and the thumbnail goes`() {
		assertEquals(
			listOf(RowTextLimits(Int.MAX_VALUE, Int.MAX_VALUE, 2, Int.MAX_VALUE, false), RowTextLimits(Int.MAX_VALUE, Int.MAX_VALUE, 2, Int.MAX_VALUE, false)),
			listOf(RowTextLimits.of(1.3f), RowTextLimits.of(2f)),
		)
	}
}
