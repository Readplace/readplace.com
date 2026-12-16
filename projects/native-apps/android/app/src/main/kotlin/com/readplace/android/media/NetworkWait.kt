package com.readplace.android.media

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume
import kotlin.time.Duration

/** Waits for a connection, for at most [limit]. True when one came. */
class NetworkWait(private val context: Context, private val limit: Duration) {
	suspend fun await(): Boolean {
		val connectivity = context.getSystemService(ConnectivityManager::class.java)
		val callbacks = mutableListOf<ConnectivityManager.NetworkCallback>()
		try {
			return withTimeoutOrNull(limit) {
				suspendCancellableCoroutine { waiting ->
					val callback = object : ConnectivityManager.NetworkCallback() {
						override fun onAvailable(network: Network) {
							if (waiting.isActive) waiting.resume(Unit)
						}
					}
					callbacks += callback
					connectivity.registerDefaultNetworkCallback(callback)
				}
			} != null
		} finally {
			callbacks.forEach(connectivity::unregisterNetworkCallback)
		}
	}
}
