import { applicationIdentifier } from "./application-identity.mjs";

export const appUpdateProvider = `    <provider android:name=".T2UpdateFileProvider" android:authorities="\${applicationId}.updates"
        android:exported="false" android:grantUriPermissions="true">
        <meta-data android:name="android.support.FILE_PROVIDER_PATHS" android:resource="@xml/t2_update_paths" />
    </provider>`;

export const appUpdateQueries = `    <queries>
        <intent>
            <action android:name="android.intent.action.INSTALL_PACKAGE" />
            <data android:mimeType="application/vnd.android.package-archive" />
        </intent>
        <intent>
            <action android:name="android.intent.action.VIEW" />
            <data android:mimeType="application/vnd.android.package-archive" />
        </intent>
    </queries>`;

export const appUpdatePaths = `<?xml version="1.0" encoding="utf-8"?>
<paths xmlns:android="http://schemas.android.com/apk/res/android">
    <cache-path name="t2-update" path="t2-updates/" />
</paths>
`;

export const appUpdateSource = `package ${applicationIdentifier}

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import androidx.annotation.Keep
import androidx.core.content.FileProvider
import java.io.File

class T2UpdateFileProvider : FileProvider()

@Keep
object NativeAppUpdate {
    private const val APK_MIME = "application/vnd.android.package-archive"
    private var lastOpened = -5000L

    @Suppress("DEPRECATION")
    private fun code(info: PackageInfo): Long =
        if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()

    @Suppress("DEPRECATION")
    private fun signers(info: PackageInfo): Set<String> =
        (if (Build.VERSION.SDK_INT >= 28) info.signingInfo?.apkContentsSigners else info.signatures)
            ?.map { it.toCharsString() }?.toSet().orEmpty()

    @Keep
    class InstalledVersion(@JvmField val name: String, @JvmField val code: Int)

    @Suppress("DEPRECATION")
    @JvmStatic
    fun installedVersion(context: Context): InstalledVersion {
        val installed = context.packageManager.getPackageInfo(context.packageName, 0)
        return InstalledVersion(installed.versionName.orEmpty(), code(installed).toInt())
    }

    @Suppress("DEPRECATION")
    @JvmStatic
    @Synchronized
    fun install(context: Context, path: String, version: String, versionCode: Int): Int {
        val packageFile = File(context.cacheDir, "t2-updates/package.apk").canonicalFile
        if (File(path).canonicalFile != packageFile || !packageFile.isFile) return 3
        val manager = context.packageManager
        val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES
            else PackageManager.GET_SIGNATURES
        val current = manager.getPackageInfo(context.packageName, flags)
        val candidate = manager.getPackageArchiveInfo(packageFile.path, flags) ?: return 3
        val currentSigners = signers(current)
        if (candidate.packageName != context.packageName || candidate.versionName != version ||
            code(candidate) != versionCode.toLong() || code(candidate) <= code(current) ||
            currentSigners.isEmpty() || signers(candidate) != currentSigners) return 3

        if (SystemClock.elapsedRealtime() - lastOpened < 1500L) return 4
        if (Build.VERSION.SDK_INT >= 26 && !manager.canRequestPackageInstalls()) {
            val settings = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + context.packageName)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            return if (launch(context, settings)) 2 else 0
        }

        val uri = FileProvider.getUriForFile(context, context.packageName + ".updates", packageFile)
        for (action in listOf(Intent.ACTION_INSTALL_PACKAGE, Intent.ACTION_VIEW)) {
            val install = Intent(action).setDataAndType(uri, APK_MIME)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            val systemInstaller = manager.queryIntentActivities(install, PackageManager.MATCH_SYSTEM_ONLY)
                .firstOrNull { it.activityInfo.exported } ?: continue
            install.setClassName(systemInstaller.activityInfo.packageName, systemInstaller.activityInfo.name)
            if (launch(context, install)) return 1
        }
        return 0
    }

    @JvmStatic
    fun openProject(context: Context, url: String): Boolean =
        launch(context, Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))

    private fun launch(context: Context, intent: Intent): Boolean = try {
        context.startActivity(intent)
        lastOpened = SystemClock.elapsedRealtime()
        true
    } catch (_: ActivityNotFoundException) {
        false
    } catch (_: SecurityException) {
        false
    }
}
`;
