import { applicationIdentifier } from "./application-identity.mjs";

/** 生成用户授权的原生后台收信前台服务。 */
export function renderBackgroundMessagingServiceSource() {
  return `package ${applicationIdentifier}

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.Context
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.annotation.Keep

class BackgroundMessagingService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int = startMessaging()

  private fun startMessaging(): Int {
    var failureStage = "foreground_start_failed"
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val channel = NotificationChannel(CHANNEL_ID, "后台收信", NotificationManager.IMPORTANCE_LOW).apply {
          setSound(null, null)
          enableVibration(false)
          setShowBadge(false)
        }
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
      }
      val openApp = PendingIntent.getActivity(this, 0,
        Intent(this, MainActivity::class.java).apply {
          addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
      val notification = NotificationCompat.Builder(this, CHANNEL_ID)
        .setSmallIcon(android.R.drawable.ic_dialog_info)
        .setContentTitle("Tango for Two")
        .setContentText("后台接收消息")
        .setContentIntent(openApp)
        .setCategory(NotificationCompat.CATEGORY_SERVICE)
        .setPriority(NotificationCompat.PRIORITY_LOW)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setSilent(true)
        .build()
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
      failureStage = "service_restore_failed"
      running = true
      launchPending = false
      if (NativeMessagingRuntime.ready) NativeMessagingRuntime.setServiceRunning(true)
      if (!onlineWanted) onlineWanted = OnlinePushRegistration.restore(this)
      if (onlineWanted) OnlinePushConnection.start(this)
      if (!wanted && !onlineWanted) {
        OnlinePushRegistration.debugStage(this, "service_stopped_inactive")
        stopSelf()
      }
      return if (onlineWanted) START_STICKY else START_NOT_STICKY
    } catch (_: Exception) {
      OnlinePushRegistration.debugStage(this, failureStage)
      stopSelf()
    }
    return START_NOT_STICKY
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    // 本机主动活动随界面退出，明确开启的云端收信仍由前台服务处理。
    wanted = false
    if (!onlineWanted) {
      // 新进程可能在 onStartCommand 前先收到任务移除回调。
      if (!running && OnlinePushRegistration.binding(this) != null) startMessaging()
      else stopSelf()
    }
    super.onTaskRemoved(rootIntent)
  }

  override fun onDestroy() {
    running = false
    launchPending = false
    if (NativeMessagingRuntime.ready) NativeMessagingRuntime.setServiceRunning(false)
    OnlinePushConnection.stop()
    stopForeground(STOP_FOREGROUND_REMOVE)
    super.onDestroy()
  }

  companion object {
    @Volatile
    var running = false
      private set
    @Volatile private var launchPending = false
    @Volatile private var wanted = false
    @Volatile private var onlineWanted = false

    @Synchronized
    fun requestStart(context: Context, online: Boolean = false): Boolean {
      if (online) onlineWanted = true else wanted = true
      if (running && !online) return true
      if (launchPending) return true
      launchPending = true
      return try {
        val service = Intent(context, BackgroundMessagingService::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(service)
        else context.startService(service)
        true
      } catch (_: Exception) {
        launchPending = false
        if (online) onlineWanted = false else wanted = false
        false
      }
    }

    @Synchronized
    fun requestStop(context: Context, online: Boolean = false): Boolean {
      if (online) onlineWanted = false else wanted = false
      if (wanted || onlineWanted) return true
      // 尚未登记的启动不能被stopService抢先取消，否则系统前台登记超时崩溃。
      if (!launchPending || running) context.stopService(Intent(context, BackgroundMessagingService::class.java))
      return true
    }

    private const val CHANNEL_ID = "t2_background_messages"
    private const val NOTIFICATION_ID = -25001
  }
}

// 只传生命周期布尔值；账号、令牌与消息不进入Intent或普通偏好文件。
@Keep
object NativeMessagingRuntime {
  @Volatile var ready = false
    private set

  fun activityReady(context: Context) {
    initialize(context)
    ready = true
    setServiceRunning(BackgroundMessagingService.running)
  }

  @JvmStatic
  fun clearMessageNotifications(context: android.content.Context): Boolean {
    return try {
      val manager = context.getSystemService(NotificationManager::class.java)
      // activeNotifications仅包含本应用；负ID为FGS，不读取消息正文或extras。
      for (notification in manager.activeNotifications) {
        if (notification.id >= 0) manager.cancel(notification.tag, notification.id)
      }
      true
    } catch (_: Exception) { false }
  }

  @JvmStatic private external fun initialize(context: android.content.Context)
  @JvmStatic external fun setForeground(foreground: Boolean)
  @JvmStatic external fun setServiceRunning(running: Boolean)
}
`;
}
