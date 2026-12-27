package com.readplace.android.core.listen

data class ListenArticle(
	val articleId: String,
	val title: String,
	val siteName: String,
	val pageLabel: String?,
	val start: Int,
	val blocks: List<String>,
)

sealed interface ListenState {
	data object Preparing : ListenState

	data object Speaking : ListenState

	data class Paused(val heard: Boolean) : ListenState

	data object Finished : ListenState

	data class NoVoice(val languageTag: String) : ListenState

	data object Stopped : ListenState
}

data class ListenSession(val article: ListenArticle, val index: Int, val state: ListenState)

data class Listening(val run: Int, val session: ListenSession?) {
	private val activeSession: ListenSession?
		get() = session?.takeIf {
			when (it.state) {
				ListenState.Preparing, ListenState.Speaking, is ListenState.Paused -> true
				ListenState.Finished, is ListenState.NoVoice, ListenState.Stopped -> false
			}
		}

	fun listen(article: ListenArticle): Listening {
		val asAnother = inNewRun(ListenSession(article = article, index = article.start, state = ListenState.Preparing))
		if (session?.article?.articleId != article.articleId || session.article.pageLabel != article.pageLabel) return asAnother
		return when (session.state) {
			ListenState.Preparing, ListenState.Speaking -> this
			is ListenState.Paused, ListenState.Stopped -> play()
			ListenState.Finished, is ListenState.NoVoice -> asAnother
		}
	}

	fun play(): Listening {
		val current = session ?: return this
		return when (val state = current.state) {
			ListenState.Preparing, ListenState.Speaking -> this
			is ListenState.Paused -> inSameRun(current, if (state.heard) ListenState.Speaking else ListenState.Preparing)
			ListenState.Stopped, is ListenState.NoVoice -> inNewRun(current.copy(state = ListenState.Preparing))
			ListenState.Finished -> inNewRun(current.copy(index = 0, state = ListenState.Preparing))
		}
	}

	fun pause(): Listening =
		when (session?.state) {
			ListenState.Preparing -> inSameRun(session, ListenState.Paused(heard = false))
			ListenState.Speaking -> inSameRun(session, ListenState.Paused(heard = true))
			else -> this
		}

	fun forward(): Listening {
		val current = activeSession ?: return this
		return if (current.index >= current.article.blocks.lastIndex) {
			inNewRun(current.copy(state = ListenState.Finished))
		} else {
			atBlock(current, current.index + 1)
		}
	}

	fun back(heardMs: Long): Listening {
		val current = activeSession ?: return this
		return atBlock(current, if (heardMs < RESTART_BLOCK_AFTER_MS) maxOf(0, current.index - 1) else current.index)
	}

	fun started(run: Int): Listening =
		if (run == this.run && session?.state == ListenState.Preparing) inSameRun(session, ListenState.Speaking) else this

	fun ended(run: Int): Listening = if (run == this.run) forward() else this

	fun failed(run: Int): Listening = endedBy(run, ListenState.Stopped)

	fun noVoice(run: Int, languageTag: String): Listening = endedBy(run, ListenState.NoVoice(languageTag))

	fun close(): Listening = copy(session = null)

	private fun endedBy(run: Int, state: ListenState): Listening {
		val current = activeSession ?: return this
		return if (run == this.run) inSameRun(current, state) else this
	}

	private fun atBlock(current: ListenSession, index: Int): Listening =
		inNewRun(
			current.copy(
				index = index,
				state = if (current.state is ListenState.Paused) ListenState.Paused(heard = false) else current.state,
			),
		)

	private fun inSameRun(current: ListenSession, state: ListenState): Listening = copy(session = current.copy(state = state))

	private fun inNewRun(next: ListenSession): Listening = Listening(run = run + 1, session = next)

	private companion object {
		const val RESTART_BLOCK_AFTER_MS = 3_000L
	}
}
