package com.readplace.android

import com.readplace.android.share.SharedMediaFile
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import org.w3c.dom.Element

/**
 * The Android analogue of the iOS `ActivationRuleTests`, which evaluates the share
 * extension's `NSExtensionActivationRule` from its own Info.plist. Here the same
 * contract lives in the manifest: which intents put Readplace in the system share
 * sheet, and which URL the OAuth redirect comes back on.
 *
 * It also pins the thing that has no compiler behind it at all — a manifest names
 * its activities by string, and AGP only *warns* when one names a class that does
 * not exist, so a share sheet can advertise Readplace with nothing behind it and
 * crash on `ClassNotFoundException` at launch. The build stays green either way.
 */
class ManifestActivationTest {
	private val namespace = "com.readplace.android"
	private val android = "http://schemas.android.com/apk/res/android"

	private val manifest: Element by lazy {
		val file = File("src/main/AndroidManifest.xml")
		assertTrue("manifest must exist at ${file.absolutePath}", file.isFile)
		DocumentBuilderFactory.newInstance()
			.apply { isNamespaceAware = true }
			.newDocumentBuilder()
			.parse(file)
			.documentElement
	}

	private fun activities(): List<Element> {
		val nodes = manifest.getElementsByTagName("activity")
		return (0 until nodes.length).mapNotNull { nodes.item(it) as? Element }
	}

	private fun activityNamed(qualifiedName: String): Element =
		activities().single { qualified(it.androidAttr("name").orEmpty()) == qualifiedName }

	private fun Element.androidAttr(name: String): String? =
		getAttributeNS(android, name).takeIf { it.isNotEmpty() }

	/** `.share.ShareActivity` → `com.readplace.android.share.ShareActivity`. */
	private fun qualified(name: String): String =
		if (name.startsWith(".")) "$namespace$name" else name

	private fun sourceFileFor(qualifiedName: String): File =
		File("src/main/kotlin/${qualifiedName.replace('.', '/')}.kt")

	@Test
	fun `every activity the manifest declares has a class behind it`() {
		val missing = activities()
			.mapNotNull { it.androidAttr("name") }
			.map { qualified(it) }
			.filterNot { sourceFileFor(it).isFile }

		assertEquals(
			"the manifest names these activities but no Kotlin file defines them; Android " +
				"resolves an activity class at launch, so each one is a crash waiting for the " +
				"intent that starts it",
			emptyList<String>(),
			missing,
		)
	}

	@Test
	fun `the share activity weathers rotation in place rather than recreating`() {
		val configChanges = activityNamed("com.readplace.android.share.ShareActivity")
			.androidAttr("configChanges").orEmpty().split("|")

		assertTrue(
			"ShareActivity must declare orientation in configChanges, or Android recreates it on rotation " +
				"and onCreate starts a second save of the same link",
			configChanges.contains("orientation"),
		)
		assertTrue(
			"ShareActivity must also declare screenSize, which a rotation raises alongside orientation on every " +
				"screen size; on its own it is not enough, because large screens before Android 15 flip " +
				"screenLayout on rotation too (see the next assertion)",
			configChanges.contains("screenSize"),
		)
		assertTrue(
			"ShareActivity must also declare screenLayout: on large screens before Android 15 a rotation also " +
				"flips screenLayout's long/size bucket (e.g. notlong-xlarge portrait to long-large landscape on an " +
				"API 34 tablet), so without it Android still recreates the Activity on rotation and onCreate starts " +
				"a second save of the same link",
			configChanges.contains("screenLayout"),
		)
	}

	@Test
	fun `the main activity weathers rotation in place so the reading list and open article survive`() {
		val configChanges = activityNamed("com.readplace.android.app.MainActivity")
			.androidAttr("configChanges").orEmpty().split("|")

		assertEquals(
			"MainActivity builds its reading list with a plain remember, so a recreation on rotation throws " +
				"away the loaded list and the open article; it must take orientation, screenSize and " +
				"screenLayout in place, as ShareActivity does",
			emptyList<String>(),
			listOf("orientation", "screenSize", "screenLayout").filterNot { it in configChanges },
		)
	}

	@Test
	fun `the launcher activity is the one the emulator recipe starts`() {
		val launcher = activities().single { activity ->
			activity.getElementsByTagName("category").let { categories ->
				(0 until categories.length).any {
					(categories.item(it) as? Element)?.androidAttr("name") ==
						"android.intent.category.LAUNCHER"
				}
			}
		}

		assertEquals("com.readplace.android.app.MainActivity", qualified(launcher.androidAttr("name").orEmpty()))
	}

	@Test
	fun `the OAuth redirect comes back on this app's own callback URL`() {
		// The server matches redirect_uri by exact string per client, so these three
		// parts ARE the registration: a drift here breaks sign-in with no compile error,
		// and reusing the iPhone app's path would let either app redeem the other's code.
		val data = manifest.getElementsByTagName("data").let { nodes ->
			(0 until nodes.length)
				.mapNotNull { nodes.item(it) as? Element }
				.single { it.androidAttr("scheme") == "readplace" }
		}

		assertEquals("readplace", data.androidAttr("scheme"))
		assertEquals("oauth-callback", data.androidAttr("host"))
		assertEquals("/android", data.androidAttr("path"))
	}

	@Test
	fun `the callback intent filter is browsable, or the browser cannot hand the code back`() {
		val filter = manifest.getElementsByTagName("intent-filter").let { nodes ->
			(0 until nodes.length)
				.mapNotNull { nodes.item(it) as? Element }
				.single { element ->
					element.getElementsByTagName("data").let { data ->
						(0 until data.length).any {
							(data.item(it) as? Element)?.androidAttr("scheme") == "readplace"
						}
					}
				}
		}

		val categories = filter.getElementsByTagName("category").let { nodes ->
			(0 until nodes.length).mapNotNull { (nodes.item(it) as? Element)?.androidAttr("name") }
		}
		assertTrue(
			"a redirect arriving from the browser needs BROWSABLE",
			categories.contains("android.intent.category.BROWSABLE"),
		)
		assertTrue(categories.contains("android.intent.category.DEFAULT"))
	}

	private fun services(): List<Element> {
		val nodes = manifest.getElementsByTagName("service")
		return (0 until nodes.length).mapNotNull { nodes.item(it) as? Element }
	}

	private fun serviceNamed(qualifiedName: String): Element =
		services().single { qualified(it.androidAttr("name").orEmpty()) == qualifiedName }

	private fun permissions(): Set<String> {
		val nodes = manifest.getElementsByTagName("uses-permission")
		return (0 until nodes.length).mapNotNull { (nodes.item(it) as? Element)?.androidAttr("name") }.toSet()
	}

	@Test
	fun `every service the manifest declares has a class behind it`() {
		val missing = services()
			.mapNotNull { it.androidAttr("name") }
			.map { qualified(it) }
			.filterNot { sourceFileFor(it).isFile }

		assertEquals(emptyList<String>(), missing)
	}

	@Test
	fun `the upload job runs only for the job scheduler`() {
		val job = serviceNamed("com.readplace.android.media.MediaUploadJobService")

		assertEquals("false", job.androidAttr("exported"))
		assertEquals("android.permission.BIND_JOB_SERVICE", job.androidAttr("permission"))
		assertTrue(
			"a user-initiated job needs RUN_USER_INITIATED_JOBS, and its network constraint needs ACCESS_NETWORK_STATE",
			permissions().containsAll(
				listOf("android.permission.RUN_USER_INITIATED_JOBS", "android.permission.ACCESS_NETWORK_STATE"),
			),
		)
	}

	@Test
	fun `the upload service is a private data sync foreground service`() {
		val service = serviceNamed("com.readplace.android.media.MediaUploadForegroundService")

		assertEquals("false", service.androidAttr("exported"))
		assertEquals("dataSync", service.androidAttr("foregroundServiceType"))
		assertTrue(permissions().contains("android.permission.FOREGROUND_SERVICE"))
	}

	private fun Element.children(tag: String): List<Element> =
		getElementsByTagName(tag).let { nodes -> (0 until nodes.length).mapNotNull { nodes.item(it) as? Element } }

	private fun shareActivityHandles(action: String, mimeType: String): Boolean =
		activityNamed("com.readplace.android.share.ShareActivity").children("intent-filter").any { filter ->
			filter.children("action").any { it.androidAttr("name") == action } &&
				filter.children("category").any { it.androidAttr("name") == "android.intent.category.DEFAULT" } &&
				filter.children("data").mapNotNull { it.androidAttr("mimeType") }.any { accepted ->
					accepted == mimeType || accepted == "*/*" || accepted == mimeType.substringBefore('/') + "/*"
				}
		}

	@Test
	fun `a shared book, audio or video file offers Readplace`() {
		val offered = listOf(
			"application/epub+zip",
			"audio/mpeg",
			"audio/mp3",
			"audio/mp4",
			"audio/x-m4a",
			"audio/m4a",
			"audio/mp4a-latm",
			"audio/x-m4b",
			"audio/m4b",
			"video/mp4",
			"video/x-m4v",
		)

		assertEquals(emptyList<String>(), offered.filterNot { shareActivityHandles("android.intent.action.SEND", it) })
	}

	@Test
	fun `several media files in one share offer Readplace`() {
		val types = SharedMediaFile.MEDIA_TYPES.toList()
		assertEquals(types, types.filter { shareActivityHandles("android.intent.action.SEND_MULTIPLE", it) })
	}

	@Test
	fun `one PDF offers Readplace and several at once do not`() {
		val actions = listOf("android.intent.action.SEND", "android.intent.action.SEND_MULTIPLE")
		assertEquals(
			listOf("android.intent.action.SEND"),
			actions.filter { shareActivityHandles(it, "application/pdf") },
		)
	}

	@Test
	fun `a file Readplace must refuse does not offer it, alone or among others`() {
		assertEquals(
			emptyList<String>(),
			listOf("image/png", "audio/flac", "video/webm", "application/octet-stream").filter {
				shareActivityHandles("android.intent.action.SEND", it) || shareActivityHandles("android.intent.action.SEND_MULTIPLE", it)
			},
		)
	}
}
