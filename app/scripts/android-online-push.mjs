import { applicationIdentifier } from "./application-identity.mjs";

export function renderAndroidOnlinePushSource(policy) {
  const root = policy.backendOrigin?.startsWith("https:") ? policy.backendOrigin : "";
  return `package ${applicationIdentifier}

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import android.net.ConnectivityManager
import android.net.Network
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import okhttp3.OkHttpClient
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.TimeUnit
import java.io.IOException
import java.util.UUID
import kotlin.random.Random

object OnlinePushRegistration {
    const val CHANNEL = "t2_online_contacts"
    private const val STORE = "t2_online_push"
    val uuid = Regex("(?i)[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")
    private val streamSecret = Regex("[a-f0-9]{64}")

    private fun store(context: Context) = context.getSharedPreferences(STORE, Context.MODE_PRIVATE)

    @Synchronized
    fun installation(context: Context): String {
        val preferences = store(context)
        return preferences.getString("installation", null) ?: UUID.randomUUID().toString().also {
            preferences.edit().putString("installation", it).apply()
        }
    }

    @Synchronized
    fun binding(context: Context): String? = store(context).getString("binding", null)

    @Synchronized
    fun activate(context: Context, binding: String, secret: String): Boolean {
        if (!uuid.matches(binding) || !streamSecret.matches(secret)) return false
        val credential = JSONObject().put("binding", binding).put("secret", secret).toString()
        if (!NativeCredentialStore.writeOnlinePush(context, credential)) return false
        val preferences = store(context)
        if (preferences.getString("binding", null) != binding) {
            if (!preferences.edit().remove("seen").remove("receipts").putString("binding", binding).commit()) {
                clear(context)
                return false
            }
        }
        if (OnlinePushConnection.configure(installation(context), binding, secret)) return true
        clear(context)
        return false
    }

    @Synchronized
    fun restore(context: Context): Boolean {
        val expected = binding(context) ?: return restoreUnavailable(context, "restore_binding_missing")
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
            return restoreUnavailable(context, "restore_notifications_disabled")
        }
        val stored = NativeCredentialStore.readOnlinePush(context)
            ?: return restoreUnavailable(context, "restore_credential_unavailable")
        val credential = try { JSONObject(stored) } catch (_: org.json.JSONException) {
            return restoreUnavailable(context, "restore_credential_invalid")
        }
        val secret = credential.optString("secret")
        if (!uuid.matches(expected) || credential.optString("binding") != expected || !streamSecret.matches(secret)) {
            return restoreUnavailable(context, "restore_binding_mismatch")
        }
        val restored = OnlinePushConnection.configure(installation(context), expected, secret)
        debugStage(context, if (restored) "restore_configured" else "restore_endpoint_unavailable")
        return restored
    }

    private fun restoreUnavailable(context: Context, stage: String): Boolean {
        debugStage(context, stage)
        return false
    }

    fun debugStage(context: Context, stage: String) {
        if (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) {
            android.util.Log.i("T2OnlinePush", stage)
        }
    }

    @Synchronized
    fun clear(context: Context) {
        OnlinePushConnection.clear()
        NativeCredentialStore.clearOnlinePush(context)
        store(context).edit().remove("binding").remove("seen").remove("receipts").commit()
        val manager = context.getSystemService(NotificationManager::class.java)
        for (notification in manager.activeNotifications) {
            if (notification.tag?.startsWith("t2-online:") == true) manager.cancel(notification.tag, notification.id)
        }
    }

    @Synchronized
    fun matches(context: Context, binding: String?): Boolean =
        !binding.isNullOrEmpty() && store(context).getString("binding", null) == binding

    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val manager = context.getSystemService(NotificationManager::class.java)
            manager.createNotificationChannel(NotificationChannel(CHANNEL, "角色主动联系", NotificationManager.IMPORTANCE_DEFAULT))
        }
    }

    @Synchronized
    fun show(context: Context, data: Map<String, String>, acknowledge: (String, String) -> Unit) {
        if (data["kind"] != "online_contact" || !matches(context, data["binding"])) return
        val role = data["role_id"]?.takeIf(uuid::matches) ?: return
        val event = data["event_id"]?.takeIf(uuid::matches) ?: return
        val cursor = data["message_cursor"]?.toLongOrNull()?.takeIf { it in 1L..9007199254740991L } ?: return
        val boundUntil = data["expires_at"]?.toLongOrNull() ?: return
        val now = System.currentTimeMillis() / 1000
        if (boundUntil <= now) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            acknowledge(event, "received")
            return
        }
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
            acknowledge(event, "received")
            return
        }

        val preferences = store(context)
        val previous = org.json.JSONObject(preferences.getString("seen", "{}") ?: "{}")
        val keys = previous.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            if (previous.optLong(key) <= now) keys.remove()
        }
        if (previous.has(event)) {
            acknowledge(event, "display_requested")
            return
        }
        ensureChannel(context)
        val manager = context.getSystemService(NotificationManager::class.java)
        val target = Intent(context, MainActivity::class.java).apply {
            action = Intent.ACTION_VIEW
            this.data = Uri.parse("t2://online/" + role + "/" + cursor)
            putExtra("t2.onlinePushBinding", data["binding"])
            putExtra("t2.onlinePushEvent", event)
            addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }
        val open = PendingIntent.getActivity(context, event.hashCode(), target,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val lockScreenNotice = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_dialog_email)
            .setContentTitle("Tango for Two")
            .setContentText("有一条新消息")
            .setContentIntent(open)
            .build()
        val notification = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_dialog_email)
            .setContentTitle("Tango for Two")
            .setContentText("角色发来一条新消息")
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(lockScreenNotice)
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .setContentIntent(open)
            .build()
        try {
            manager.notify("t2-online:" + role, 1, notification)
            preferences.edit().putString("seen", previous.put(event, boundUntil).toString()).apply()
            receipt(context, "display_requested", event)
            acknowledge(event, "display_requested")
        } catch (_: SecurityException) { acknowledge(event, "received") }
    }

    @Synchronized
    fun receipt(context: Context, stage: String, event: String) {
        val current = binding(context) ?: return
        val now = System.currentTimeMillis() / 1000
        val preferences = store(context)
        val pending = org.json.JSONObject(preferences.getString("receipts", "{}") ?: "{}")
        val keys = pending.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            if (pending.optJSONObject(key)?.optLong("observed_at")?.let { it < now - 7 * 86400 } != false) keys.remove()
        }
        val key = event + ":" + stage
        if (!pending.has(key)) {
            val entry = org.json.JSONObject()
                .put("event_id", event).put("stage", stage).put("binding", current).put("observed_at", now)
            pending.put(key, entry)
            preferences.edit().putString("receipts", pending.toString()).apply()
        }
        if (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) {
            android.util.Log.i("T2OnlinePush", stage + " " + event)
        }
    }

    @Synchronized
    fun pendingReceipts(context: Context): String = store(context).getString("receipts", "{}") ?: "{}"

    @Synchronized
    fun acknowledge(context: Context, event: String, stage: String, binding: String) {
        if (!matches(context, binding)) return
        val preferences = store(context)
        val pending = org.json.JSONObject(preferences.getString("receipts", "{}") ?: "{}")
        pending.remove(event + ":" + stage)
        preferences.edit().putString("receipts", pending.toString()).apply()
    }
}

object OnlinePushConnection {
    private data class Session(val installation: String, val binding: String, val secret: String)

    private val handler = Handler(Looper.getMainLooper())
    private val client = OkHttpClient.Builder().pingInterval(15, TimeUnit.SECONDS)
        .followRedirects(false).followSslRedirects(false).build()
    private val directoryClient = client.newBuilder().callTimeout(5, TimeUnit.SECONDS).build()
    private val root = ${JSON.stringify(root)}
    private data class Directory(val version: Long, val host: String, val json: String)
    private var directory: Directory? = null
    private var directoryCall: Call? = null
    private var lastDirectoryCheck = 0L
    private val refreshDirectory = Runnable { connect() }
    @Volatile private var session: Session? = null
    @Volatile private var context: Context? = null
    private var network: ConnectivityManager? = null
    private var socket: WebSocket? = null
    private var retryLimitMs = 1_000L
    private var openedAtMs: Long? = null
    private val reconnect = Runnable { connect() }
    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            handler.post {
                socket?.cancel()
                socket = null
                resetBackoff()
                handler.removeCallbacks(reconnect)
                connect()
            }
        }
    }

    fun configured(binding: String?): Boolean = binding != null && session?.binding == binding && context != null

    fun configure(installation: String, binding: String, secret: String): Boolean {
        if (!root.startsWith("https://")) return false
        val next = Session(installation, binding, secret)
        if (session == next) return true
        session = next
        handler.post {
            if (session !== next) return@post
            socket?.cancel()
            socket = null
            resetBackoff()
            handler.removeCallbacks(reconnect)
            connect()
        }
        return true
    }

    fun clear() {
        session = null
        handler.post {
            socket?.cancel()
            socket = null
            handler.removeCallbacks(reconnect)
        }
    }

    fun start(service: Context) {
        if (context != null) return
        context = service.applicationContext
        network = service.getSystemService(ConnectivityManager::class.java)
        try { network?.registerDefaultNetworkCallback(callback) } catch (_: RuntimeException) {}
        connect()
    }

    fun stop() {
        context = null
        handler.removeCallbacks(reconnect)
        handler.removeCallbacks(refreshDirectory)
        directoryCall?.cancel()
        directoryCall = null
        try { network?.unregisterNetworkCallback(callback) } catch (_: IllegalArgumentException) {}
        network = null
        socket?.cancel()
        socket = null
        resetBackoff()
    }

    private fun parseDirectory(json: String): Directory? = try {
        val host = root.removePrefix("https://")
        val value = JSONObject(json)
        val number = value.get("version")
        val version = if (number is Int || number is Long) (number as Number).toLong() else 0L
        val services = value.getJSONObject("services")
        val names = setOf("account", "game", "gateway", "messages")
        val label = Regex("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
        fun allowed(candidate: String): Boolean {
            if (candidate == host || candidate == "www." + host) return true
            val suffix = ".svc." + host
            return candidate.endsWith(suffix) && candidate.length <= 238 &&
                candidate.removeSuffix(suffix).split('.').all { label.matches(it) }
        }
        if (value.keys().asSequence().toSet() != setOf("schema", "root", "version", "services") ||
            value.getInt("schema") != 1 || value.getString("root") != host || version < 1 ||
            services.keys().asSequence().toSet() != names || names.any { !allowed(services.getString(it)) }) null
        else Directory(version, services.getString("messages"), json)
    } catch (_: Exception) { null }

    private fun connect() {
        val activeContext = context ?: return
        if (session == null || directoryCall != null) return
        val storage = activeContext.getSharedPreferences("t2_official_messages", Context.MODE_PRIVATE)
        if (directory == null) directory = storage.getString(root, null)?.let { parseDirectory(it) }
        val remaining = 60_000L - (SystemClock.elapsedRealtime() - lastDirectoryCheck)
        if (lastDirectoryCheck != 0L && remaining > 0L) {
            directory?.let { open(it.host) }
            handler.removeCallbacks(refreshDirectory)
            handler.postDelayed(refreshDirectory, remaining)
            return
        }
        val call = directoryClient.newCall(Request.Builder().url(root + "/api/public/official-services").build())
        directoryCall = call
        fun complete(next: Directory?) {
            handler.post {
                if (directoryCall !== call) return@post
                directoryCall = null
                if (context !== activeContext || session == null) return@post
                val old = directory
                if (next != null && (old == null || next.version > old.version || next == old)) {
                    if (next.host != old?.host) {
                        socket?.cancel()
                        socket = null
                    }
                    directory = next
                    if (next != old) storage.edit().putString(root, next.json).apply()
                    lastDirectoryCheck = SystemClock.elapsedRealtime()
                }
                directory?.let { open(it.host) }
                handler.removeCallbacks(refreshDirectory)
                handler.postDelayed(refreshDirectory, if (next != null && lastDirectoryCheck != 0L) 60_000L else 10_000L)
            }
        }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) = complete(null)
            override fun onResponse(call: Call, response: Response) {
                val next = try {
                    response.use {
                        val source = it.body?.source()
                        if (it.code != 200 || source == null || source.request(8193)) null
                        else parseDirectory(source.readUtf8())
                    }
                } catch (_: IOException) { null }
                complete(next)
            }
        })
    }

    private fun open(host: String) {
        val activeContext = context ?: return
        val activeSession = session ?: return
        if (socket != null) return
        val request = Request.Builder().url("wss://" + host + "/api/push/android-stream")
            .header("Authorization", "Bearer " + activeSession.secret)
            .header("X-T2-Installation", activeSession.installation).build()
        socket = client.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                handler.post {
                    if (socket === webSocket && session === activeSession) {
                        openedAtMs = SystemClock.elapsedRealtime()
                        if (activeContext.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) {
                            android.util.Log.i("T2OnlinePush", "stream_connected")
                        }
                    }
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                handler.post {
                    if (socket === webSocket && session === activeSession && context != null && text.length <= 2048) {
                        val payload = try { JSONObject(text) } catch (_: org.json.JSONException) { return@post }
                        val values = payload.keys().asSequence().associateWith { payload.optString(it) }
                        OnlinePushRegistration.show(activeContext, values) { event, stage ->
                            webSocket.send(JSONObject().put("event_id", event).put("stage", stage).toString())
                        }
                    }
                }
            }

            override fun onFailure(webSocket: WebSocket, error: Throwable, response: Response?) {
                if (response?.code == 401 || response?.code == 403) {
                    handler.post {
                        if (socket === webSocket && session === activeSession) {
                            OnlinePushRegistration.clear(activeContext)
                            BackgroundMessagingService.requestStop(activeContext, online = true)
                        }
                    }
                } else {
                    retry(webSocket)
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
                retry(webSocket)
            }
        })
    }

    private fun retry(closed: WebSocket) {
        handler.post {
            if (socket !== closed) return@post
            socket = null
            if (context == null || session == null) return@post
            val openedAt = openedAtMs
            if (openedAt != null && SystemClock.elapsedRealtime() - openedAt >= 30_000L) resetBackoff()
            openedAtMs = null
            // Add jitter so many installations do not reconnect on the same tick.
            val waitMs = Random.nextLong(retryLimitMs / 2, retryLimitMs + 1)
            handler.postDelayed(reconnect, waitMs)
            retryLimitMs = (retryLimitMs * 2).coerceAtMost(30_000L)
        }
    }

    private fun resetBackoff() {
        retryLimitMs = 1_000L
        openedAtMs = null
    }
}
`;
}
