package com.readplace.android.core

import java.io.IOException

object OfflineReading {
	fun isTransportFailure(error: Throwable): Boolean = error is IOException
}
