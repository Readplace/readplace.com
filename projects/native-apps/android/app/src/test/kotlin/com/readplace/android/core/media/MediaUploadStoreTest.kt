package com.readplace.android.core.media

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class MediaUploadStoreTest {
	@get:Rule
	val folder = TemporaryFolder()

	private fun store() = MediaUploadStore(folder.root)

	@Test
	fun `a created record is listed, persisted and given its own job id`() {
		val store = store()

		val first = store.create(uri = "content://files/1", fileName = "dune.epub", byteLength = 10, readlists = emptySet(), now = 1)
		val second = store.create(uri = "content://files/2", fileName = "talk.mp3", byteLength = null, readlists = emptySet(), now = 2)

		assertEquals(listOf(first, second), store.records)
		assertEquals(first.jobId + 1, second.jobId)
		assertEquals(MediaUploadPhase.WAITING, first.phase)
		assertFalse(first.scheduled)
		assertTrue(File(folder.root, "media-uploads/${first.id.raw}.json").isFile)
	}

	@Test
	fun `an update after purgeAll does not bring a record back`() {
		val store = store()
		val record = store.create(uri = "content://files/1", fileName = "dune.epub", byteLength = 10, readlists = emptySet(), now = 1)

		store.purgeAll()
		val updated = store.update(record.id) { it.copy(phase = MediaUploadPhase.DONE) }
		store.reportProgress(record.id, 5)

		assertNull(updated)
		assertEquals(emptyList<MediaUploadRecord>(), store.records)
		assertEquals(emptyMap<MediaUploadId, Long>(), store.progress)
		assertFalse(File(folder.root, "media-uploads").exists())
		assertEquals(emptyList<MediaUploadRecord>(), store().records)
	}

	@Test
	fun `a second claim is refused until release, and a missing record cannot be claimed`() {
		val store = store()
		val record = store.create(uri = "content://files/1", fileName = "dune.epub", byteLength = 10, readlists = emptySet(), now = 1)

		assertTrue(store.claim(record.id))
		assertFalse(store.claim(record.id))
		assertTrue(store.isClaimed(record.id))
		store.release(record.id)
		assertFalse(store.isClaimed(record.id))
		assertTrue(store.claim(record.id))
		assertFalse(store.claim(MediaUploadId("gone")))
	}

	@Test
	fun `a new store on the same folder reads the records and no progress`() {
		val store = store()
		val record = store.create(uri = "content://files/1", fileName = "dune.epub", byteLength = 10, readlists = setOf("/readlist/work"), now = 1)
		val changed = store.update(record.id) { it.copy(phase = MediaUploadPhase.SENDING, sends = 1) }
		store.reportProgress(record.id, 7)
		assertEquals(mapOf(record.id to 7L), store.progress)

		val reopened = store()

		assertEquals(listOf(changed), reopened.records)
		assertEquals(changed, reopened.get(record.id))
		assertEquals(emptyMap<MediaUploadId, Long>(), reopened.progress)
		assertFalse(reopened.isClaimed(record.id))
	}

	@Test
	fun `delete removes the record, its file and its progress`() {
		val store = store()
		val record = store.create(uri = "content://files/1", fileName = "dune.epub", byteLength = 10, readlists = emptySet(), now = 1)
		store.reportProgress(record.id, 3)

		store.delete(record.id)

		assertNull(store.get(record.id))
		assertEquals(emptyMap<MediaUploadId, Long>(), store.progress)
		assertEquals(emptyList<MediaUploadRecord>(), store().records)
	}

	@Test
	fun `a record written before uploads kept their readlists still loads`() {
		val directory = File(folder.root, "media-uploads").apply { mkdirs() }
		File(directory, "old.json").writeText(
			"""{"id":"old","jobId":7300000,"uri":"content://files/1","fileName":"dune.epub","byteLength":10,"scheduled":true,"createdAt":1}""",
		)

		val record = store().records.single()

		assertEquals(MediaUploadId("old"), record.id)
		assertEquals(emptySet<String>(), record.readlists)
	}

	@Test
	fun `an unreadable or malformed file in the folder is skipped`() {
		val directory = File(folder.root, "media-uploads").apply { mkdirs() }
		File(directory, "garbage.json").writeText("{ not json")
		File(directory, "folder.json").mkdirs()
		File(directory, "note.txt").writeText("ignored")

		assertEquals(emptyList<MediaUploadRecord>(), store().records)
	}

	@Test
	fun `settled and staged describe the record`() {
		val record = store().create(uri = "content://files/1", fileName = "a.mp4", byteLength = 1, readlists = emptySet(), now = 1)

		assertFalse(record.isSettled)
		assertFalse(record.isStaged)
		assertTrue(record.copy(phase = MediaUploadPhase.DONE).isSettled)
		assertTrue(record.copy(phase = MediaUploadPhase.FAILED).isSettled)
		assertFalse(record.copy(selfHref = "/upload/1").isStaged)
		assertTrue(record.copy(selfHref = "/upload/1", confirmHref = "/upload/1/received").isStaged)
	}

	@Test
	fun `a host keeps its upload until it lets go, and a purge forgets every host`() {
		val store = store()
		val record = store.create(uri = "content://files/1", fileName = "dune.epub", byteLength = 10, readlists = emptySet(), now = 1)

		store.host(record.id)
		assertTrue(store.isHosted(record.id))
		store.unhost(record.id)
		assertFalse(store.isHosted(record.id))
		store.host(record.id)
		store.purgeAll()
		assertFalse(store.isHosted(record.id))
	}
}
