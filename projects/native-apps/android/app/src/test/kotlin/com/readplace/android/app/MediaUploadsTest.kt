package com.readplace.android.app

import org.junit.Assert.assertSame
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class MediaUploadsTest {
	@Test
	fun `two callers of MediaUploads of get the same store`() {
		val application = RuntimeEnvironment.getApplication()

		assertSame(MediaUploads.of(application).store, MediaUploads.of(application.applicationContext).store)
	}
}
