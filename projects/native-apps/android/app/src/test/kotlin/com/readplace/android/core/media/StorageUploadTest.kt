package com.readplace.android.core.media

import com.readplace.android.RecordingServer
import com.readplace.android.RecordingServer.Gate
import com.readplace.android.RecordingServer.Stub
import com.readplace.android.core.NativeCleartextPolicy
import com.readplace.android.core.SirenAction
import com.readplace.android.core.SirenField
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.IOException
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.concurrent.thread

class StorageUploadTest {
	@get:Rule
	val storage = RecordingServer()

	private fun form(href: String): SirenAction =
		SirenAction(
			name = "upload-content",
			href = href,
			method = "POST",
			title = null,
			type = "multipart/form-data",
			fields = listOf(
				SirenField(name = "success_action_status", type = "hidden", value = "201"),
				SirenField(name = "file", type = "file", value = null),
				SirenField(name = "key", type = "hidden", value = "pending/u1/original"),
				SirenField(name = "Policy", type = "hidden", value = null),
			),
		)

	private fun uploader(host: String, dispatcher: kotlinx.coroutines.CoroutineDispatcher) =
		StorageUpload(NativeCleartextPolicy(setOf(host)), dispatcher)

	private fun bytes(count: Int) = ByteArray(count) { (it % 251).toByte() }

	@Test
	fun `posts the served fields in order with the file last, and no Readplace credentials`() = runTest {
		storage.handle { Stub(201) }
		val progress = mutableListOf<Long>()
		val content = bytes(150_000)

		val answer = uploader(storage.host, StandardTestDispatcher(testScheduler)).send(
			form = form("${storage.baseUrl}/bucket"),
			fileName = "Dune.epub",
			byteLength = content.size.toLong(),
			open = { ByteArrayInputStream(content) },
			onProgress = { progress += it },
		)

		assertEquals(StorageAnswer.Stored, answer)
		val record = storage.records.single()
		assertNull(record.header("Authorization"))
		assertNull(record.header("Cookie"))
		assertEquals(record.body.size.toString(), record.header("Content-Length"))
		val text = String(record.body, Charsets.ISO_8859_1)
		val order = listOf("name=\"success_action_status\"", "name=\"key\"", "name=\"Policy\"", "name=\"file\"; filename=\"Dune.epub\"")
			.map { text.indexOf(it) }
		assertTrue("every part is present: $order", order.all { it >= 0 })
		assertEquals(order.sorted(), order)
		assertTrue(text.contains("pending/u1/original"))
		assertEquals(listOf(65_536L, 131_072L, 150_000L), progress)
	}

	@Test
	fun `a refusal and a redirect are answered, and the redirect is not followed`() = runTest {
		for (stub in listOf(Stub(403), Stub.redirect("https://elsewhere.example/"))) {
			storage.handle { stub }
			val before = storage.records.size

			val answer = uploader(storage.host, StandardTestDispatcher(testScheduler)).send(
				form = form("${storage.baseUrl}/bucket"),
				fileName = "a.mp3",
				byteLength = 3,
				open = { ByteArrayInputStream(bytes(3)) },
				onProgress = {},
			)

			assertEquals(StorageAnswer.Refused(stub.status), answer)
			assertEquals(before + 1, storage.records.size)
		}
	}

	@Test
	fun `a file shorter or longer than announced fails the request`() = runTest {
		storage.handle { Stub(201) }
		for (actual in listOf(2, 5)) {
			try {
				uploader(storage.host, StandardTestDispatcher(testScheduler)).send(
					form = form("${storage.baseUrl}/bucket"),
					fileName = "a.mp3",
					byteLength = 3,
					open = { ByteArrayInputStream(bytes(actual)) },
					onProgress = {},
				)
				fail("a $actual-byte file announced as 3 must fail")
			} catch (_: IOException) {
			}
		}
	}

	@Test
	fun `a file that is gone or whose access ended fails as unreadable`() = runTest {
		storage.handle { Stub(201) }
		val failures = listOf<() -> InputStream>(
			{ throw SecurityException("grant ended") },
			{ throw java.io.FileNotFoundException("gone") },
		)
		for (open in failures) {
			try {
				uploader(storage.host, StandardTestDispatcher(testScheduler)).send(
					form = form("${storage.baseUrl}/bucket"),
					fileName = "a.mp3",
					byteLength = 3,
					open = open,
					onProgress = {},
				)
				fail("an unreadable file must fail")
			} catch (_: UnreadableFile) {
			}
		}
	}

	@Test
	fun `a file whose permission ends while it is read is an unreadable file`() = runTest {
		storage.handle { Stub(201) }
		val revokedAfterOneChunk = object : InputStream() {
			private var reads = 0

			override fun read(): Int = throw SecurityException("grant ended")

			override fun read(buffer: ByteArray, offset: Int, count: Int): Int =
				if (reads++ == 0) minOf(count, 3) else throw SecurityException("grant ended")
		}
		try {
			uploader(storage.host, StandardTestDispatcher(testScheduler)).send(
				form = form("${storage.baseUrl}/bucket"),
				fileName = "a.mp3",
				byteLength = 10,
				open = { revokedAfterOneChunk },
				onProgress = {},
			)
			fail("a file that can no longer be read must fail")
		} catch (_: UnreadableFile) {
		}
	}

	@Test
	fun `a misdirected-request answer is not resent, because the body is one-shot`() = runTest {
		storage.handle { Stub(421) }

		val answer = uploader(storage.host, StandardTestDispatcher(testScheduler)).send(
			form = form("${storage.baseUrl}/bucket"),
			fileName = "a.mp3",
			byteLength = 3,
			open = { ByteArrayInputStream(bytes(3)) },
			onProgress = {},
		)

		assertEquals(StorageAnswer.Refused(421), answer)
		assertEquals(1, storage.records.size)
	}

	@Test
	fun `a form with no address fails before any request`() = runTest {
		try {
			uploader(storage.host, StandardTestDispatcher(testScheduler)).send(
				form = form("not a url"),
				fileName = "a.mp3",
				byteLength = 1,
				open = { ByteArrayInputStream(bytes(1)) },
				onProgress = {},
			)
			fail("a form with no usable address must fail")
		} catch (_: IOException) {
		}
		assertEquals(0, storage.records.size)
	}

	private class CountingStorage(private val dropAfterBytes: Long?) : AutoCloseable {
		private val socket = ServerSocket(0, 1, InetAddress.getLoopbackAddress())
		val connections = AtomicInteger()
		val received = AtomicLong()
		val announced = AtomicLong(-1)
		val url: String get() = "http://127.0.0.1:${socket.localPort}/bucket"

		private val worker = thread(isDaemon = true) {
			while (!socket.isClosed) {
				val client = try {
					socket.accept()
				} catch (_: IOException) {
					break
				}
				connections.incrementAndGet()
				client.use { serve(it.getInputStream(), it.getOutputStream()) }
			}
		}

		private fun serve(input: InputStream, output: java.io.OutputStream) {
			val head = StringBuilder()
			while (!head.endsWith("\r\n\r\n")) {
				val next = input.read()
				if (next < 0) return
				head.append(next.toChar())
			}
			val length = Regex("(?i)content-length: (\\d+)").find(head)!!.groupValues[1].toLong()
			announced.set(length)
			val chunk = ByteArray(64 * 1024)
			var total = 0L
			while (total < length) {
				if (dropAfterBytes != null && total >= dropAfterBytes) return
				val read = input.read(chunk)
				if (read < 0) return
				total += read
				received.set(total)
			}
			output.write("HTTP/1.1 201 Created\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
			output.flush()
		}

		override fun close() {
			socket.close()
			worker.join(1_000)
		}
	}

	private class GeneratedStream(private val length: Long) : InputStream() {
		private var position = 0L

		override fun read(): Int = if (position >= length) -1 else (position++ % 251).toInt()

		override fun read(buffer: ByteArray, offset: Int, count: Int): Int {
			if (position >= length) return -1
			val take = minOf(count.toLong(), length - position).toInt()
			for (index in 0 until take) buffer[offset + index] = ((position + index) % 251).toByte()
			position += take
			return take
		}
	}

	@Test
	fun `a source of several hundred megabytes streams through without being held`() = runBlocking {
		val length = 600L * 1024 * 1024
		CountingStorage(dropAfterBytes = null).use { server ->
			val answer = uploader("127.0.0.1", Dispatchers.IO).send(
				form = form(server.url),
				fileName = "long.mp4",
				byteLength = length,
				open = { GeneratedStream(length) },
				onProgress = {},
			)

			assertEquals(StorageAnswer.Stored, answer)
			assertEquals(server.announced.get(), server.received.get())
			assertTrue(server.received.get() > length)
		}
	}

	@Test
	fun `a dropped connection fails after exactly one request`() = runBlocking {
		val length = 8L * 1024 * 1024
		CountingStorage(dropAfterBytes = 1024 * 1024).use { server ->
			try {
				uploader("127.0.0.1", Dispatchers.IO).send(
					form = form(server.url),
					fileName = "long.mp4",
					byteLength = length,
					open = { GeneratedStream(length) },
					onProgress = {},
				)
				fail("a dropped connection must fail")
			} catch (_: IOException) {
			}

			assertEquals(1, server.connections.get())
		}
	}

	@Test
	fun `cancelling the coroutine cancels the call`() = runBlocking {
		val gate = Gate()
		storage.handle { gate.holding(Stub(201)) }

		val sending = async(Dispatchers.IO) {
			uploader(storage.host, Dispatchers.IO).send(
				form = form("${storage.baseUrl}/bucket"),
				fileName = "a.mp3",
				byteLength = 3,
				open = { ByteArrayInputStream(bytes(3)) },
				onProgress = {},
			)
		}
		withContext(Dispatchers.IO) { gate.awaitArrival() }
		sending.cancel()
		sending.join()
		gate.release()

		assertTrue(sending.isCancelled)
	}
}
