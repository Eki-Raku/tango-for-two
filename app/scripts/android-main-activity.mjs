import { applicationIdentifier } from "./application-identity.mjs";


export function renderMainActivitySource(policy = { allowDebugCleartext: false }) {
  const mixedContentMode = policy.allowDebugCleartext
    ? "WebSettings.MIXED_CONTENT_ALWAYS_ALLOW"
    : "WebSettings.MIXED_CONTENT_NEVER_ALLOW";
  return `package ${applicationIdentifier}

import android.content.Intent
import androidx.annotation.Keep
import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.view.View
import android.webkit.WebSettings
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.activity.OnBackPressedCallback
import androidx.core.graphics.Insets
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

class MainActivity : TauriActivity() {
  override val handleBackNavigation: Boolean = true

  private var mainWebView: WebView? = null
  private var pendingDeepLink: String? = null
  private var pendingNotification: String? = null
  @Volatile
  private var activityResumed = false
  @Volatile
  private var safeAreaInsets = Insets.NONE

  private val bridge = object {
    fun reportNativeSessionFailure(code: String) {
      if (code in setOf("native_auth_transient", "native_auth_terminal", "native_auth_invalid",
        "native_session_replaced", "native_ipc_denied", "native_ipc_command_missing",
        "native_ipc_invalid_arguments", "native_ipc_unavailable")) {
        android.util.Log.w("T2NativeAuth", code)
      }
    }

    fun onlinePushInstallation(): String = OnlinePushRegistration.installation(applicationContext)

    fun onlinePushBinding(): String? = OnlinePushRegistration.binding(applicationContext)

    fun onlinePushConfigured(): Boolean = OnlinePushConnection.configured(OnlinePushRegistration.binding(applicationContext))

    fun onlinePushNotificationsAllowed(): Boolean =
      NotificationManagerCompat.from(this@MainActivity).areNotificationsEnabled() &&
        (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
          ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.POST_NOTIFICATIONS)
            == PackageManager.PERMISSION_GRANTED)

    fun openOnlinePushNotificationSettings() {
      this@MainActivity.runOnUiThread {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
          openNotificationSettings(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, packageName))) return@runOnUiThread
        openNotificationSettings(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + packageName)))
      }
    }

    fun openOnlineContactNotificationSettings() {
      this@MainActivity.runOnUiThread {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          OnlinePushRegistration.ensureChannel(applicationContext)
          if (openNotificationSettings(Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
              .putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
              .putExtra(Settings.EXTRA_CHANNEL_ID, OnlinePushRegistration.CHANNEL))) return@runOnUiThread
        }
        openOnlinePushNotificationSettings()
      }
    }

    private fun openNotificationSettings(settings: Intent): Boolean = try {
      startActivity(settings)
      true
    } catch (_: android.content.ActivityNotFoundException) {
      false
    } catch (_: SecurityException) {
      false
    }

    fun onlinePushReceipts(): String = OnlinePushRegistration.pendingReceipts(applicationContext)

    fun acknowledgeOnlinePushReceipt(event: String, stage: String, binding: String) {
      OnlinePushRegistration.acknowledge(applicationContext, event, stage, binding)
    }

    fun startOnlinePush(binding: String, secret: String): Boolean {
      if (!activityResumed || !onlinePushNotificationsAllowed()) return false
      if (!OnlinePushRegistration.activate(applicationContext, binding, secret)) return false
      if (BackgroundMessagingService.requestStart(this@MainActivity, online = true)) return true
      OnlinePushRegistration.clear(applicationContext)
      return false
    }

    fun stopOnlinePush() {
      OnlinePushRegistration.clear(applicationContext)
      BackgroundMessagingService.requestStop(this@MainActivity, online = true)
    }

    fun setBackgroundMessagingEnabled(enabled: Boolean): Boolean =
      updateBackgroundMessaging(enabled)

    // 只报告系统电池优化豁免；该值不证明厂商省电策略已经设为“无限制”。
    fun getBackgroundRunStatus(): String = JSONObject().apply {
      put("unrestricted", isIgnoringBatteryOptimizations())
      put("vendor", backgroundRunVendor())
    }.toString()

    fun openBackgroundRunSettings(): Boolean = openBatteryOptimizationSettings()

    fun takePendingNotification(): String? = synchronized(this@MainActivity) {
      val target = pendingNotification
      pendingNotification = null
      target
    }

    fun takePendingDeepLink(): String? = synchronized(this@MainActivity) {
      val route = pendingDeepLink
      pendingDeepLink = null
      route
    }

  }

  override fun onCreate(savedInstanceState: Bundle?) {
    pendingDeepLink = checkedDeepLink(intent)
      ?: savedInstanceState?.getString(PENDING_DEEP_LINK_KEY)
        ?.takeUnless { it.startsWith("t2://online/") }
    pendingNotification = notificationTarget(intent)
      ?: savedInstanceState?.getString("t2.pendingNotification")
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    NativeMessagingRuntime.activityReady(applicationContext)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    notificationTarget(intent)?.let { target ->
      synchronized(this) { pendingNotification = target }
      emitPendingNotification()
    }
    checkedDeepLink(intent)?.let { route ->
      synchronized(this) { pendingDeepLink = route }
      emitPendingDeepLink()
    }
  }

  override fun onResume() {
    super.onResume()
    activityResumed = true
    NativeMessagingRuntime.setForeground(true)
    applyWebViewSafeArea()
    mainWebView?.let { ViewCompat.requestApplyInsets(it) }
    emitPendingDeepLink()
    emitPendingNotification()
    // 用户从系统省电页返回时，页面据此重新读取实际豁免状态。
    mainWebView?.post {
      mainWebView?.evaluateJavascript("window.dispatchEvent(new Event('t2-native-resume'));", null)
    }
  }

  override fun onPause() {
    activityResumed = false
    NativeMessagingRuntime.setForeground(false)
    super.onPause()
  }

  // 仅由Rust调用；不触发页面脚本、不传递凭据。
  @Keep
  fun stopBackgroundMessagingFromNative() {
    updateBackgroundMessaging(false)
  }

  @Keep
  fun resetNotificationRuntimeFromNative() {
    synchronized(this) {
      pendingNotification = null
      if (pendingDeepLink?.startsWith("t2://online/") == true) pendingDeepLink = null
    }
    intent?.removeExtra("LocalNotficationObject")
    if (intent?.getStringExtra("t2.onlinePushBinding") != null) intent?.data = null
    OnlinePushRegistration.clear(applicationContext)
    BackgroundMessagingService.requestStop(this, online = true)
    updateBackgroundMessaging(false)
  }

  override fun onDestroy() {
    activityResumed = false
    if (isFinishing) updateBackgroundMessaging(false)
    super.onDestroy()
  }

  // 只允许前台用户操作启动；关闭不受页面可见性或通知权限限制。
  private fun updateBackgroundMessaging(enabled: Boolean): Boolean {
    return try {
      if (!enabled) {
        BackgroundMessagingService.requestStop(this)
      } else if (!NotificationManagerCompat.from(this).areNotificationsEnabled()
        || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
          && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED)) {
        BackgroundMessagingService.requestStop(this)
        false
      } else if (!activityResumed) {
        BackgroundMessagingService.running
      } else {
        BackgroundMessagingService.requestStart(this)
      }
    } catch (_: Exception) { false }
  }

  private fun isIgnoringBatteryOptimizations(): Boolean = try {
    (getSystemService(POWER_SERVICE) as PowerManager).isIgnoringBatteryOptimizations(packageName)
  } catch (_: Exception) { false }

  private fun backgroundRunVendor(): String {
    val brand = (Build.MANUFACTURER + " " + Build.BRAND).lowercase()
    return if (listOf("xiaomi", "redmi", "poco").any { brand.contains(it) }) "xiaomi" else "android"
  }

  // 标准请求意图的实际页面由系统决定，不能据此推断厂商省电策略。
  // 不可用时依次退回系统豁免列表与应用信息页；只在用户点击时调用。
  private fun openBatteryOptimizationSettings(): Boolean {
    val packageUri = Uri.parse("package:" + packageName)
    if (backgroundRunVendor() == "xiaomi") {
      try {
        startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, packageUri))
        return true
      } catch (_: Exception) {}
    }
    val candidates = listOf(
      Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, packageUri),
      Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS),
      Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, packageUri),
    )
    // 包可见性会过滤意图解析结果，直接按顺序启动并以实际异常判定不可用。
    for (intent in candidates) {
      try {
        startActivity(intent)
        return true
      } catch (_: Exception) {}
    }
    return false
  }

  override fun onSaveInstanceState(outState: Bundle) {
    synchronized(this) {
      pendingDeepLink?.let { outState.putString(PENDING_DEEP_LINK_KEY, it) }
      pendingNotification?.let { outState.putString("t2.pendingNotification", it) }
    }
    super.onSaveInstanceState(outState)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    mainWebView = webView
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        // 复用前端顶层浮层的 Escape 消费；未消费才交还页面历史/退出行为。
        webView.evaluateJavascript("""
          (() => {
            const event = new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true});
            (document.activeElement || document).dispatchEvent(event);
            return event.defaultPrevented;
          })()
        """.trimIndent()) { consumed ->
          if (consumed != "true") {
            isEnabled = false
            try { this@MainActivity.onBackPressedDispatcher.onBackPressed() }
            finally { isEnabled = true }
          }
        }
      }
    })
    // 老版 WebView 不会把 IME 遮挡传给 visualViewport；在原生内容区统一留出键盘高度。
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val keyboardBottom = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
      if (view.paddingBottom != keyboardBottom) {
        view.setPadding(view.paddingLeft, view.paddingTop, view.paddingRight, keyboardBottom)
      }
      // 已在原生布局处理的 IME 不再交给新版 WebView 重复缩小可视区。
      WindowInsetsCompat.Builder(insets)
        .setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE)
        .build()
    }
    ViewCompat.requestApplyInsets(content)
    // Android's Tauri page is HTTPS. The generated network policy still limits
    // cleartext to one debug host; release builds retain the strict default.
    webView.settings.mixedContentMode = ${mixedContentMode}
    webView.settings.domStorageEnabled = true
    webView.settings.javaScriptEnabled = true
    webView.settings.cacheMode = WebSettings.LOAD_DEFAULT
    webView.settings.allowContentAccess = false
    webView.settings.loadsImagesAutomatically = true
    installPageBridge(webView)
    ViewCompat.setOnApplyWindowInsetsListener(webView) { _, windowInsets ->
      safeAreaInsets = windowInsets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
      )
      applyWebViewSafeArea()
      windowInsets
    }
    applyWebViewSafeArea()
    ViewCompat.requestApplyInsets(webView)
    emitPendingDeepLink()
  }

  private fun applyWebViewSafeArea() {
    val script = "window.dispatchEvent(new CustomEvent('t2-native-safe-area',{detail:" +
      safeAreaInsetsJson() + "}));"
    mainWebView?.post { mainWebView?.evaluateJavascript(script, null) }
  }

  private fun installPageBridge(webView: WebView) {
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
      !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
    val origins = APP_PAGE_ORIGINS
    WebViewCompat.addWebMessageListener(webView, "T2NativeChannel", origins) { _, message, origin, isMainFrame, reply ->
      if (!isMainFrame || origin.toString() !in origins) return@addWebMessageListener
      if (message.type != WebMessageCompat.TYPE_STRING) return@addWebMessageListener
      val raw = message.data?.takeIf { it.length <= 4096 } ?: return@addWebMessageListener
      val request = try { JSONObject(raw) } catch (_: org.json.JSONException) { return@addWebMessageListener }
      val id = request.optInt("id", 0).takeIf { it > 0 } ?: return@addWebMessageListener
      val args = request.optJSONArray("args") ?: return@addWebMessageListener
      val response = JSONObject().put("id", id)
      try {
        val result: Any? = when (request.optString("method")) {
          "reportNativeSessionFailure" -> bridge.reportNativeSessionFailure(args.getString(0))
          "onlinePushInstallation" -> bridge.onlinePushInstallation()
          "onlinePushBinding" -> bridge.onlinePushBinding()
          "onlinePushConfigured" -> bridge.onlinePushConfigured()
          "onlinePushNotificationsAllowed" -> bridge.onlinePushNotificationsAllowed()
          "openOnlinePushNotificationSettings" -> bridge.openOnlinePushNotificationSettings()
          "openOnlineContactNotificationSettings" -> bridge.openOnlineContactNotificationSettings()
          "onlinePushReceipts" -> bridge.onlinePushReceipts()
          "acknowledgeOnlinePushReceipt" -> bridge.acknowledgeOnlinePushReceipt(
            args.getString(0), args.getString(1), args.getString(2),
          )
          "startOnlinePush" -> bridge.startOnlinePush(args.getString(0), args.getString(1))
          "stopOnlinePush" -> bridge.stopOnlinePush()
          "setBackgroundMessagingEnabled" -> bridge.setBackgroundMessagingEnabled(args.getBoolean(0))
          "getBackgroundRunStatus" -> bridge.getBackgroundRunStatus()
          "openBackgroundRunSettings" -> bridge.openBackgroundRunSettings()
          "takePendingNotification" -> bridge.takePendingNotification()
          "takePendingDeepLink" -> bridge.takePendingDeepLink()
          "safeAreaInsets" -> safeAreaInsetsJson()
          else -> throw IllegalArgumentException("unknown page bridge method")
        }
        response.put("value", if (result === Unit || result == null) JSONObject.NULL else result)
      } catch (_: Exception) {
        response.put("error", true)
      }
      reply.postMessage(response.toString())
    }
    WebViewCompat.addDocumentStartJavaScript(webView, PAGE_BRIDGE_SCRIPT, origins)
  }

  private fun safeAreaInsetsJson(): String {
    val insets = safeAreaInsets
    return JSONObject().apply {
      put("top", insets.top)
      put("right", insets.right)
      put("bottom", insets.bottom)
      put("left", insets.left)
    }.toString()
  }

  private fun emitPendingDeepLink() {
    if (synchronized(this) { pendingDeepLink } == null) return
    mainWebView?.post {
      mainWebView?.evaluateJavascript("window.dispatchEvent(new Event('t2-native-deep-link'));", null)
    }
  }

  private fun notificationTarget(intent: Intent?): String? {
    if (intent?.action != Intent.ACTION_MAIN) return null
    if (intent.getStringExtra("NotificationUserAction") == "dismiss") return null
    // Tauri notification plugin 2.3.x serializes the original notification here.
    // Retain only the navigation target; frontend validates account and role.
    val raw = intent.getStringExtra("LocalNotficationObject") ?: return null
    return try { JSONObject(raw).optJSONObject("extra")?.optJSONObject("t2Target")?.toString() }
      catch (_: Exception) { null }
  }

  private fun emitPendingNotification() {
    if (synchronized(this) { pendingNotification } == null) return
    mainWebView?.post {
      mainWebView?.evaluateJavascript("window.dispatchEvent(new Event('t2-notification-open'));", null)
    }
  }

  private fun checkedDeepLink(intent: Intent?): String? {
    val route = routeFromDeepLink(intent?.data) ?: return null
    if (!route.startsWith("t2://online/")) return route
    val binding = intent?.getStringExtra("t2.onlinePushBinding") ?: return null
    if (!OnlinePushRegistration.matches(applicationContext, binding)) return null
    val event = intent.getStringExtra("t2.onlinePushEvent")
    if (event != null && OnlinePushRegistration.uuid.matches(event)) {
      OnlinePushRegistration.receipt(applicationContext, "opened", event)
    }
    return route
  }

  private fun routeFromDeepLink(uri: Uri?): String? {
    val normalizedScheme = uri?.scheme?.lowercase() ?: return null
    if (normalizedScheme != "t2") return null
    if (!uri.userInfo.isNullOrEmpty() || uri.port != -1) return null
    if (!uri.query.isNullOrEmpty() || !uri.fragment.isNullOrEmpty()) return null
    val host = uri.host?.lowercase() ?: return null
    val segments = uri.pathSegments.filter { it.isNotBlank() }
    if (host in STATIC_DEEP_LINK_ROUTES && segments.isEmpty()) {
      return "t2://" + host
    }
    if (host == "online" && segments.size == 2 && OnlinePushRegistration.uuid.matches(segments[0])) {
      val cursor = segments[1].toLongOrNull() ?: return null
      if (cursor in 1L..9007199254740991L) return "t2://online/" + segments[0] + "/" + cursor
      return null
    }
    if (host == "roles" && segments.size == 2 && segments[1] == "edit") {
      val roleId = segments[0].toLongOrNull()
      if (roleId != null && roleId > 0) return "t2://roles/" + roleId + "/edit"
    }
    return null
  }

  companion object {
    private const val PENDING_DEEP_LINK_KEY = "t2.pendingDeepLink"
    private val APP_PAGE_ORIGINS = setOf("http://tauri.localhost", "https://tauri.localhost")
    private val PAGE_BRIDGE_SCRIPT = """
      (function() {
        const channel = window.T2NativeChannel;
        if (window !== window.top || !channel) return;
        let nextId = 0;
        const pending = new Map();
        channel.onmessage = ({data}) => {
          const reply = JSON.parse(data);
          const call = pending.get(reply.id);
          if (!call) return;
          pending.delete(reply.id);
          clearTimeout(call.timer);
          if (reply.error) call.reject(new Error('Native bridge rejected the request'));
          else call.resolve(reply.value);
        };
        const request = (method, ...args) => new Promise((resolve, reject) => {
          const id = ++nextId;
          const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error('Native bridge timed out'));
          }, 5000);
          pending.set(id, {resolve, reject, timer});
          try { channel.postMessage(JSON.stringify({id, method, args})); }
          catch (error) {
            clearTimeout(timer);
            pending.delete(id);
            reject(error);
          }
        });
        const methods = [
          'reportNativeSessionFailure', 'onlinePushInstallation', 'onlinePushBinding',
          'onlinePushConfigured', 'onlinePushNotificationsAllowed', 'openOnlinePushNotificationSettings',
          'openOnlineContactNotificationSettings', 'onlinePushReceipts', 'acknowledgeOnlinePushReceipt',
          'startOnlinePush', 'stopOnlinePush', 'setBackgroundMessagingEnabled', 'getBackgroundRunStatus',
          'openBackgroundRunSettings', 'takePendingNotification', 'takePendingDeepLink',
        ];
        window.T2NativeBridge = Object.freeze(Object.fromEntries(
          methods.map(method => [method, (...args) => request(method, ...args)])
        ));
        // Android reports WindowInsets in physical pixels, while fixed CSS
        // positioning uses CSS pixels. Keep the native bridge density-neutral.
        const cssPixelRatio = Math.max(1, Number(window.devicePixelRatio) || 1);
        const normalizeInset = (value) => Math.max(0, Number(value) || 0) / cssPixelRatio;
        const applySafeArea = (insets) => {
          const root = document.documentElement;
          if (!root || !insets) return false;
          root.style.setProperty('--safe-top', String(normalizeInset(insets.top)) + 'px');
          root.style.setProperty('--safe-right', String(normalizeInset(insets.right)) + 'px');
          root.style.setProperty('--safe-bottom', String(normalizeInset(insets.bottom)) + 'px');
          root.style.setProperty('--safe-left', String(normalizeInset(insets.left)) + 'px');
          return true;
        };
        let receivedInsets = false;
        const applyInitialSafeArea = () => {
          if (!receivedInsets) request('safeAreaInsets').then(raw => {
            if (!receivedInsets && raw) applySafeArea(JSON.parse(raw));
          }).catch(() => {});
        };
        document.addEventListener('DOMContentLoaded', applyInitialSafeArea, { once: true });
        window.addEventListener('t2-native-safe-area', (event) => {
          receivedInsets = applySafeArea(event.detail);
        });
      })();
    """.trimIndent()
    private val STATIC_DEEP_LINK_ROUTES = setOf(
      "chat", "memory", "diary", "roles", "schedule", "workshop", "profile", "settings"
    )
  }
}
`;
}
