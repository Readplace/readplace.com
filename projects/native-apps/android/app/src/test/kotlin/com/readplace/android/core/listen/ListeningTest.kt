package com.readplace.android.core.listen

import org.junit.Assert.assertEquals
import org.junit.Test

class ListeningTest {
	private val article = ListenArticle(
		articleId = "a1",
		title = "The tide tables",
		siteName = "Harbour Notes",
		pageLabel = "Page 2 of 9",
		start = 1,
		blocks = listOf("The tide tables", "First.", "Second.", "Third."),
	)
	private val another = article.copy(articleId = "a2", start = 2)
	private val idle = Listening(run = 4, session = null)

	private val unheard = ListenState.Paused(heard = false)
	private val heard = ListenState.Paused(heard = true)
	private val noVoice = ListenState.NoVoice(languageTag = "is")
	private val active = listOf(ListenState.Preparing, ListenState.Speaking, unheard, heard)
	private val inactive = listOf(ListenState.Finished, noVoice, ListenState.Stopped)
	private val stillActive = listOf(ListenState.Preparing, ListenState.Speaking, unheard, unheard)

	private fun at(state: ListenState, run: Int = 4, index: Int = 2, article: ListenArticle = this.article) =
		Listening(run = run, session = ListenSession(article = article, index = index, state = state))

	private fun assertUnchanged(values: List<Listening>, call: (Listening) -> Listening) {
		assertEquals(values, values.map(call))
	}

	@Test
	fun `listen with no session prepares the article at its start in a new run`() {
		assertEquals(at(ListenState.Preparing, run = 5, index = 1), idle.listen(article))
	}

	@Test
	fun `listen to another article prepares it at its start in a new run`() {
		assertEquals(
			(active + inactive).map { at(ListenState.Preparing, run = 5, index = 2, article = another) },
			(active + inactive).map { at(it, index = 3).listen(another) },
		)
	}

	@Test
	fun `listen to another page of the same article is another article`() {
		val nextPage = article.copy(pageLabel = "Page 3 of 9")

		assertEquals(at(ListenState.Preparing, run = 5, index = 1, article = nextPage), at(ListenState.Speaking).listen(nextPage))
	}

	@Test
	fun `listen to the article being prepared or spoken changes nothing`() {
		assertUnchanged(listOf(at(ListenState.Preparing), at(ListenState.Speaking))) { it.listen(article.copy(start = 3)) }
	}

	@Test
	fun `listen to the paused article plays the article the session holds`() {
		assertEquals(
			listOf(at(ListenState.Speaking), at(ListenState.Preparing)),
			listOf(at(heard), at(unheard)).map { it.listen(article.copy(start = 3)) },
		)
	}

	@Test
	fun `listen to the stopped article prepares the same block the session holds`() {
		assertEquals(at(ListenState.Preparing, run = 5), at(ListenState.Stopped).listen(article.copy(start = 3)))
	}

	@Test
	fun `listen to the same article once finished or without a voice starts it as another`() {
		val again = article.copy(start = 3)

		assertEquals(
			List(2) { at(ListenState.Preparing, run = 5, index = 3, article = again) },
			listOf(at(ListenState.Finished), at(noVoice)).map { it.listen(again) },
		)
	}

	@Test
	fun `play speaks a paused block that was heard in the same run`() {
		assertEquals(at(ListenState.Speaking), at(heard).play())
	}

	@Test
	fun `play prepares a paused block that was not heard in the same run`() {
		assertEquals(at(ListenState.Preparing), at(unheard).play())
	}

	@Test
	fun `play after a failure prepares the same block in a new run`() {
		assertEquals(
			List(2) { at(ListenState.Preparing, run = 5) },
			listOf(at(ListenState.Stopped), at(noVoice)).map(Listening::play),
		)
	}

	@Test
	fun `play once finished prepares the title in a new run`() {
		assertEquals(at(ListenState.Preparing, run = 5, index = 0), at(ListenState.Finished, index = 3).play())
	}

	@Test
	fun `play changes nothing while preparing or speaking or with no session`() {
		assertUnchanged(listOf(at(ListenState.Preparing), at(ListenState.Speaking), idle), Listening::play)
	}

	@Test
	fun `pause while preparing has heard nothing`() {
		assertEquals(at(unheard), at(ListenState.Preparing).pause())
	}

	@Test
	fun `pause while speaking has heard the block`() {
		assertEquals(at(heard), at(ListenState.Speaking).pause())
	}

	@Test
	fun `pause changes nothing in any other state or with no session`() {
		assertUnchanged((listOf(unheard, heard) + inactive).map { at(it) } + idle, Listening::pause)
	}

	@Test
	fun `forward moves to the next block in a new run`() {
		assertEquals(
			stillActive.map { at(it, run = 5, index = 3) },
			active.map { at(it).forward() },
		)
	}

	@Test
	fun `forward on the last block finishes in a new run`() {
		assertEquals(
			active.map { at(ListenState.Finished, run = 5, index = 3) },
			active.map { at(it, index = 3).forward() },
		)
	}

	@Test
	fun `forward changes nothing when not active or with no session`() {
		assertUnchanged(inactive.map { at(it) } + idle, Listening::forward)
	}

	@Test
	fun `a block that ended moves to the next block in a new run`() {
		assertEquals(
			stillActive.map { at(it, run = 5, index = 3) },
			active.map { at(it).ended(run = 4) },
		)
	}

	@Test
	fun `the last block that ended finishes in a new run`() {
		assertEquals(
			active.map { at(ListenState.Finished, run = 5, index = 3) },
			active.map { at(it, index = 3).ended(run = 4) },
		)
	}

	@Test
	fun `ended changes nothing when not active or with no session`() {
		assertUnchanged(inactive.map { at(it) } + idle) { it.ended(run = 4) }
	}

	@Test
	fun `back under three seconds moves to the block before in a new run`() {
		assertEquals(
			stillActive.map { at(it, run = 5, index = 1) },
			active.map { at(it).back(heardMs = 2_999) },
		)
	}

	@Test
	fun `back under three seconds on the title starts the title again`() {
		assertEquals(at(ListenState.Speaking, run = 5, index = 0), at(ListenState.Speaking, index = 0).back(heardMs = 0))
	}

	@Test
	fun `back from three seconds starts this block again in a new run`() {
		assertEquals(
			stillActive.map { at(it, run = 5) },
			active.map { at(it).back(heardMs = 3_000) },
		)
	}

	@Test
	fun `back changes nothing when not active or with no session`() {
		assertUnchanged(inactive.map { at(it) } + idle) { it.back(heardMs = 0) }
	}

	@Test
	fun `a prepared block that started is spoken`() {
		assertEquals(at(ListenState.Speaking), at(ListenState.Preparing).started(run = 4))
	}

	@Test
	fun `started changes nothing in any other state or with no session`() {
		assertUnchanged((listOf(ListenState.Speaking, unheard, heard) + inactive).map { at(it) } + idle) { it.started(run = 4) }
	}

	@Test
	fun `an active block that failed is stopped`() {
		assertEquals(active.map { at(ListenState.Stopped) }, active.map { at(it).failed(run = 4) })
	}

	@Test
	fun `failed changes nothing when not active or with no session`() {
		assertUnchanged(inactive.map { at(it) } + idle) { it.failed(run = 4) }
	}

	@Test
	fun `an active block without a voice names the language`() {
		assertEquals(active.map { at(noVoice) }, active.map { at(it).noVoice(run = 4, languageTag = "is") })
	}

	@Test
	fun `noVoice changes nothing when not active or with no session`() {
		assertUnchanged(inactive.map { at(it) } + idle) { it.noVoice(run = 4, languageTag = "de") }
	}

	@Test
	fun `close drops the session and keeps the run`() {
		assertEquals(
			List(8) { idle },
			(active + inactive).map { at(it).close() } + idle.close(),
		)
	}

	@Test
	fun `a late callback from an older run changes nothing`() {
		val lateCallbacks = listOf<(Listening) -> Listening>(
			{ it.started(run = 4) },
			{ it.ended(run = 4) },
			{ it.failed(run = 4) },
			{ it.noVoice(run = 4, languageTag = "is") },
		)
		val closed = at(ListenState.Speaking).close()
		val reopened = closed.listen(article)

		for (late in lateCallbacks) {
			assertUnchanged(active.map { at(it, run = 5) } + closed + reopened, late)
		}
	}
}
