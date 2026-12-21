package com.readplace.android.app

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UploadNoticePermissionTest {
	private class MemoryFlags : KeyValueFlags {
		val values = mutableMapOf<String, Boolean>()

		override fun getBoolean(key: String): Boolean? = values[key]

		override fun putBoolean(key: String, value: Boolean) {
			values[key] = value
		}
	}

	@Test
	fun `asks once, the first time the app opens while an upload is running`() {
		val permission = UploadNoticePermission(MemoryFlags())

		assertTrue(permission.claimAsk(uploadRunning = true, granted = false))
		assertFalse(permission.claimAsk(uploadRunning = true, granted = false))
	}

	@Test
	fun `does not ask with no upload running, and keeps the ask for when one is`() {
		val permission = UploadNoticePermission(MemoryFlags())

		assertFalse(permission.claimAsk(uploadRunning = false, granted = false))
		assertTrue(permission.claimAsk(uploadRunning = true, granted = false))
	}

	@Test
	fun `does not ask when already granted`() {
		assertFalse(UploadNoticePermission(MemoryFlags()).claimAsk(uploadRunning = true, granted = true))
	}
}
