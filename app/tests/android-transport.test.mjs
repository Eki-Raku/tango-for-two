import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { renderBackgroundMessagingServiceSource } from "../scripts/android-messaging-service.mjs";
import { renderNativeCredentialStoreSource } from "../scripts/android-credential-store.mjs";
import { renderAndroidOnlinePushSource } from "../scripts/android-online-push.mjs";

import {
  patchGradle,
  patchManifest,
  patchNotificationClickPayload,
  prepareTauriAndroidTransport,
  renderMainActivitySource,
  renderNetworkSecurityConfig,
  renderReleaseNetworkSecurityConfig,
  resolveAndroidTransportPolicy,
  syncAndroidLauncherIcons,
} from "../scripts/prepare-tauri-android-transport.mjs";

const scriptSource = readFileSync(new URL("../scripts/prepare-tauri-android-transport.mjs", import.meta.url), "utf8");
const NOTIFICATION_CLICK_FIXTURE = "fun show(invoke: Invoke) {\n    val notification = invoke.parseArgs(Notification::class.java)";

const GRADLE_FIXTURE = `android {
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "true"
    }
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
        }
        getByName("release") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
        }
    }
}`;

const MANIFEST_FIXTURE = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <application android:usesCleartextTraffic="true">
    <activity android:name=".MainActivity" android:exported="true">
      <intent-filter>
        <action android:name="android.intent.action.MAIN" />
      </intent-filter>
    </activity>
  </application>
</manifest>`;

test("HTTPS packaged builds disable cleartext in every Android build type", () => {
  const policy = resolveAndroidTransportPolicy("https://api.example.test", { buildProfile: "release" });
  assert.equal(policy.allowDebugCleartext, false);
  assert.equal(policy.allowReleaseCleartext, false);

  const gradle = patchGradle(GRADLE_FIXTURE, policy);
  assert.doesNotMatch(gradle, /usesCleartextTraffic"\]\s*=\s*"true"/);
  assert.equal((gradle.match(/usesCleartextTraffic"\]\s*=\s*"false"/g) || []).length, 3);

  const networkConfig = renderNetworkSecurityConfig(policy);
  assert.match(networkConfig, /base-config cleartextTrafficPermitted="false"/);
  assert.doesNotMatch(networkConfig, /domain-config/);
});

test("HTTP development builds allow cleartext only for the configured host", () => {
  const policy = resolveAndroidTransportPolicy("http://dev-api.example.test:8080", { buildProfile: "debug" });
  assert.equal(policy.allowDebugCleartext, true);
  assert.equal(policy.allowReleaseCleartext, false);
  assert.equal(policy.backendHost, "dev-api.example.test");

  const gradle = patchGradle(GRADLE_FIXTURE, policy);
  const debugBlock = gradle.match(/getByName\("debug"\)\s*\{[\s\S]*?\n\s*\}/)?.[0] || "";
  const releaseBlock = gradle.match(/getByName\("release"\)\s*\{[\s\S]*?\n\s*\}/)?.[0] || "";
  assert.match(debugBlock, /usesCleartextTraffic"\]\s*=\s*"true"/);
  assert.match(releaseBlock, /usesCleartextTraffic"\]\s*=\s*"false"/);

  const networkConfig = renderNetworkSecurityConfig(policy);
  assert.match(networkConfig, /base-config cleartextTrafficPermitted="false"/);
  assert.match(networkConfig, /domain-config cleartextTrafficPermitted="true"/);
  assert.match(networkConfig, /<domain includeSubdomains="false">dev-api\.example\.test<\/domain>/);
  assert.doesNotMatch(networkConfig, /includeSubdomains="true"/);

  const releaseConfig = renderReleaseNetworkSecurityConfig();
  assert.match(releaseConfig, /base-config cleartextTrafficPermitted="false"/);
  assert.doesNotMatch(releaseConfig, /domain-config/);
});

test("release builds reject an HTTP backend", () => {
  assert.throws(
    () => resolveAndroidTransportPolicy("http://api.example.test", { buildProfile: "release" }),
    /HTTPS backend/,
  );
});

test("Android transport rejects normalized loopback backend variants", () => {
  for (const backendUrl of [
    "https://localhost.",
    "https://foo.localhost",
    "https://127.0.0.2",
    "https://127.1",
    "https://[::1]",
    "https://[::ffff:127.0.0.1]",
  ]) {
    assert.throws(
      () => resolveAndroidTransportPolicy(backendUrl, { buildProfile: "release" }),
      /non-loopback Android backend host/,
      backendUrl,
    );
  }
});

test("desktop builds ignore an existing generated Android project", (context) => {
  const androidAppRoot = mkdtempSync(join(tmpdir(), "t2-android-context-"));
  context.after(() => rmSync(androidAppRoot, { recursive: true, force: true }));
  writeFileSync(join(androidAppRoot, "build.gradle.kts"), "android {}\n", "utf8");

  assert.deepEqual(
    prepareTauriAndroidTransport({
      androidAppRoot,
      backendUrl: "http://desktop-api.example.test",
      buildProfile: "release",
      platform: "macos",
    }),
    { applied: false, reason: "not-android-context" },
  );
});

test("Android preparation replaces stale launcher icons from the governed T² iconset", (context) => {
  const testRoot = mkdtempSync(join(tmpdir(), "t2-android-icons-"));
  context.after(() => rmSync(testRoot, { recursive: true, force: true }));
  const androidAppRoot = join(testRoot, "app");
  const iconSourceRoot = join(testRoot, "icons", "android");
  const targetIcon = join(androidAppRoot, "src/main/res/mipmap-mdpi/ic_launcher.png");
  const governedForeground = join(iconSourceRoot, "drawable/ic_launcher_foreground.xml");
  const qualifiedForeground = join(androidAppRoot, "src/main/res/drawable-v24/ic_launcher_foreground.xml");
  const unrelatedResource = join(androidAppRoot, "src/main/res/values/strings.xml");

  mkdirSync(join(androidAppRoot, "src/main/java/com/tangofortwo"), { recursive: true });
  mkdirSync(join(androidAppRoot, "src/main/res/mipmap-mdpi"), { recursive: true });
  mkdirSync(join(androidAppRoot, "src/main/res/drawable-v24"), { recursive: true });
  mkdirSync(join(androidAppRoot, "src/main/res/values"), { recursive: true });
  mkdirSync(join(iconSourceRoot, "mipmap-mdpi"), { recursive: true });
  mkdirSync(join(iconSourceRoot, "drawable"), { recursive: true });
  writeFileSync(join(androidAppRoot, "build.gradle.kts"), GRADLE_FIXTURE, "utf8");
  writeFileSync(join(androidAppRoot, "src/main/AndroidManifest.xml"), MANIFEST_FIXTURE, "utf8");
  const activityPath = join(androidAppRoot, "src/main/java/com/tangofortwo/MainActivity.kt");
  writeFileSync(activityPath, "package com.tangofortwo\nclass MainActivity : TauriActivity()", "utf8");
  writeFileSync(targetIcon, "tauri-default-icon");
  writeFileSync(qualifiedForeground, "tauri-default-adaptive-foreground");
  writeFileSync(unrelatedResource, "<resources />", "utf8");
  writeFileSync(join(iconSourceRoot, "mipmap-mdpi/ic_launcher.png"), "t2-brand-icon");
  writeFileSync(governedForeground, "t2-brand-adaptive-foreground");
  const pluginRoot = join(testRoot, "tauri-plugin-notification-2.3.3/android");
  mkdirSync(join(pluginRoot, "src/main/java"), { recursive: true });
  const upstreamSource = join(pluginRoot, "src/main/java/NotificationPlugin.kt");
  writeFileSync(upstreamSource, NOTIFICATION_CLICK_FIXTURE);
  writeFileSync(join(testRoot, "tauri.settings.gradle"),
    `project(':tauri-plugin-notification').projectDir = new File(${JSON.stringify(pluginRoot)})`);
  writeFileSync(join(testRoot, "build.gradle.kts"), "// generated root project\n");

  const result = prepareTauriAndroidTransport({
    androidAppRoot,
    iconSourceRoot,
    backendUrl: "https://api.example.test",
    buildProfile: "release",
    platform: "android",
  });

  assert.equal(readFileSync(targetIcon, "utf8"), "t2-brand-icon");
  assert.equal(readFileSync(qualifiedForeground, "utf8"), "t2-brand-adaptive-foreground");
  assert.equal(readFileSync(unrelatedResource, "utf8"), "<resources />");
  assert.equal(readFileSync(activityPath, "utf8"), renderMainActivitySource(result.policy));
  assert.equal(readFileSync(join(androidAppRoot, "src/main/java/com/tangofortwo/BackgroundMessagingService.kt"), "utf8"),
    renderBackgroundMessagingServiceSource());
  assert.match(readFileSync(activityPath, "utf8"), /handleBackNavigation/);
  assert.ok(result.changes.includes("src/main/java/com/tangofortwo/MainActivity.kt"));
  assert.ok(result.changes.includes("src/main/res/mipmap-mdpi/ic_launcher.png"));
  assert.ok(result.changes.includes("src/main/res/drawable-v24/ic_launcher_foreground.xml"));
  assert.equal(readFileSync(upstreamSource, "utf8"), NOTIFICATION_CLICK_FIXTURE);
  assert.equal(readFileSync(join(testRoot, "t2-notification-click/T2NotificationPlugin.kt"), "utf8"),
    patchNotificationClickPayload(NOTIFICATION_CLICK_FIXTURE));
  const rootGradle = readFileSync(join(testRoot, "build.gradle.kts"), "utf8");
  assert.match(rootGradle, /project\(":tauri-plugin-notification"\)/);
  assert.match(rootGradle, /exclude\("\*\*\/NotificationPlugin\.kt"\)/);
  assert.match(rootGradle, /tasks\.withType<org\.jetbrains\.kotlin\.gradle\.tasks\.KotlinCompile>\(\)/);
  assert.match(rootGradle, /source\(rootProject\.file\("t2-notification-click"\)\)/);

  const secondResult = prepareTauriAndroidTransport({
    androidAppRoot,
    iconSourceRoot,
    backendUrl: "https://api.example.test",
    buildProfile: "release",
    platform: "android",
  });
  assert.ok(!secondResult.changes.includes("src/main/res/drawable-v24/ic_launcher_foreground.xml"));
  assert.deepEqual(secondResult.changes, []);
});

test("Android launcher icon dry-run reports stale qualified resources without modifying them", (context) => {
  const testRoot = mkdtempSync(join(tmpdir(), "t2-android-icons-dry-run-"));
  context.after(() => rmSync(testRoot, { recursive: true, force: true }));
  const iconSourceRoot = join(testRoot, "icons", "android");
  const androidResRoot = join(testRoot, "generated", "src", "main", "res");
  const qualifiedRoot = join(androidResRoot, "drawable-v24");
  const qualifiedForeground = join(qualifiedRoot, "ic_launcher_foreground.xml");
  const siblingResource = join(qualifiedRoot, "unrelated.xml");

  mkdirSync(join(iconSourceRoot, "mipmap-mdpi"), { recursive: true });
  mkdirSync(join(iconSourceRoot, "drawable"), { recursive: true });
  mkdirSync(qualifiedRoot, { recursive: true });
  writeFileSync(join(iconSourceRoot, "mipmap-mdpi/ic_launcher.png"), "t2-brand-icon");
  writeFileSync(join(iconSourceRoot, "drawable/ic_launcher_foreground.xml"), "t2-brand-foreground");
  writeFileSync(qualifiedForeground, "tauri-default-foreground");
  writeFileSync(siblingResource, "sibling-resource");

  const changes = syncAndroidLauncherIcons({ iconSourceRoot, androidResRoot, dryRun: true });

  assert.ok(changes.includes("drawable-v24/ic_launcher_foreground.xml"));
  assert.equal(readFileSync(qualifiedForeground, "utf8"), "tauri-default-foreground");
  assert.equal(readFileSync(siblingResource, "utf8"), "sibling-resource");
});

test("Android launcher icon dry-run supports an absent generated resource root", (context) => {
  const testRoot = mkdtempSync(join(tmpdir(), "t2-android-icons-missing-res-"));
  context.after(() => rmSync(testRoot, { recursive: true, force: true }));
  const iconSourceRoot = join(testRoot, "icons", "android");
  const androidResRoot = join(testRoot, "generated", "src", "main", "res");

  mkdirSync(join(iconSourceRoot, "mipmap-mdpi"), { recursive: true });
  mkdirSync(join(iconSourceRoot, "drawable"), { recursive: true });
  writeFileSync(join(iconSourceRoot, "mipmap-mdpi/ic_launcher.png"), "t2-brand-icon");
  writeFileSync(join(iconSourceRoot, "drawable/ic_launcher_foreground.xml"), "t2-brand-foreground");

  assert.deepEqual(
    syncAndroidLauncherIcons({ iconSourceRoot, androidResRoot, dryRun: true }).sort(),
    ["drawable/ic_launcher_foreground.xml", "mipmap-mdpi/ic_launcher.png"],
  );
  assert.equal(existsSync(androidResRoot), false);
});

test("direct CLI execution never forces Android transport outside an Android build", () => {
  assert.doesNotMatch(scriptSource, /prepareTauriAndroidTransport\(\{\s*force:\s*true\s*\}\)/);
  assert.match(scriptSource, /resolveFrontendBackendUrl/);
  assert.doesNotMatch(scriptSource, /process\.env\.GAME_BACKEND_URL/);
});

test("Android manifest stays placeholder-driven and registers the current deep-link scheme", () => {
  const manifest = patchManifest(MANIFEST_FIXTURE);
  assert.match(manifest, /android:usesCleartextTraffic="\$\{usesCleartextTraffic\}"/);
  assert.match(manifest, /android:networkSecurityConfig="@xml\/network_security_config"/);
  assert.match(manifest, /android\.intent\.category\.BROWSABLE/);
  assert.match(manifest, /android:scheme="t2"/);
  assert.deepEqual([...manifest.matchAll(/android:scheme="([^"]+)"/g)].map(match => match[1]), ["t2"]);
  assert.doesNotMatch(manifest, /android:host="\*"/);
  assert.equal(patchManifest(manifest), manifest);
});

test("MainActivity enables back navigation without permissive WebView transport flags", () => {
  const source = renderMainActivitySource();
  assert.match(source, /override val handleBackNavigation: Boolean = true/);
  assert.match(source, /OnBackPressedCallback\(true\)/);
  assert.match(source, /return event\.defaultPrevented/);
  assert.match(source, /if \(consumed != "true"\)/);
  assert.match(source, /this@MainActivity\.onBackPressedDispatcher\.onBackPressed\(\)/);
  assert.match(source, /MIXED_CONTENT_NEVER_ALLOW/);
  assert.match(source, /allowContentAccess = false/);
  assert.doesNotMatch(source, /MIXED_CONTENT_ALWAYS_ALLOW/);
  assert.match(source, /onNewIntent/);
  assert.match(source, /onSaveInstanceState/);
  assert.match(source, /onResume/);
  assert.match(source, /takePendingDeepLink/);
  assert.match(source, /t2-native-deep-link/);
  assert.match(source, /val normalizedScheme = uri\?\.scheme\?\.lowercase\(\) \?: return null/);
  assert.match(source, /if \(normalizedScheme != "t2"\) return null/);
  assert.match(
    source,
    /pendingDeepLink = checkedDeepLink\(intent\)\s*\?: savedInstanceState\?\.getString\(PENDING_DEEP_LINK_KEY\)\s*\?\.takeUnless/,
  );
  assert.match(source, /OnlinePushRegistration\.matches\(applicationContext, binding\)/);
});

test("Android reserves IME space once for both old and new WebViews", () => {
  const manifest = patchManifest(MANIFEST_FIXTURE);
  assert.match(manifest, /android:windowSoftInputMode="adjustResize"/);
  assert.equal(patchManifest(manifest), manifest);
  const source = renderMainActivitySource();
  assert.match(source, /findViewById<View>\(android\.R\.id\.content\)/);
  assert.match(source, /getInsets\(WindowInsetsCompat\.Type\.ime\(\)\)\.bottom/);
  assert.match(source, /setPadding\(view\.paddingLeft, view\.paddingTop, view\.paddingRight, keyboardBottom\)/);
  assert.match(source, /\.setInsets\(WindowInsetsCompat\.Type\.ime\(\), Insets\.NONE\)/);
});

test("MainActivity bridges system-bar and cutout insets into root safe-area CSS variables across page navigation", () => {
  const source = renderMainActivitySource();

  assert.match(source, /import androidx\.core\.graphics\.Insets/);
  assert.match(source, /import androidx\.core\.view\.ViewCompat/);
  assert.match(source, /import androidx\.core\.view\.WindowInsetsCompat/);
  assert.match(source, /import androidx\.webkit\.WebViewCompat/);
  assert.match(source, /import androidx\.webkit\.WebViewFeature/);
  assert.match(source, /@Volatile\s+private var safeAreaInsets = Insets\.NONE/);
  assert.match(
    source,
    /ViewCompat\.setOnApplyWindowInsetsListener\(webView\) \{ _, windowInsets ->[\s\S]*?windowInsets\.getInsets\(\s*WindowInsetsCompat\.Type\.systemBars\(\) or WindowInsetsCompat\.Type\.displayCutout\(\)\s*\)[\s\S]*?applyWebViewSafeArea\(\)[\s\S]*?windowInsets/,
  );
  assert.match(source, /private fun applyWebViewSafeArea\(\)/);
  for (const property of ["--safe-top", "--safe-right", "--safe-bottom", "--safe-left"]) {
    assert.match(source, new RegExp(`setProperty\\('${property}', .*px'\\)`));
  }
  assert.match(source, /ViewCompat\.requestApplyInsets\(webView\)/);
  assert.match(source, /installPageBridge\(webView\)/);
  assert.match(source, /WebViewCompat\.addDocumentStartJavaScript\(webView, PAGE_BRIDGE_SCRIPT, origins\)/);
  assert.match(source, /if \(!isMainFrame \|\| origin.toString\(\) !in origins\) return@addWebMessageListener/);
  assert.match(source, /setOf\("http:\/\/tauri\.localhost", "https:\/\/tauri\.localhost"\)/);
  assert.doesNotMatch(source, /addJavascriptInterface|setOf\("\*"\)/);
  assert.match(source, /window\.addEventListener\('t2-native-safe-area'/);
  assert.match(
    source,
    /const cssPixelRatio = Math\.max\(1, Number\(window\.devicePixelRatio\) \|\| 1\);/,
  );
  assert.match(
    source,
    /const normalizeInset = \(value\) => Math\.max\(0, Number\(value\) \|\| 0\) \/ cssPixelRatio;/,
  );
  assert.doesNotMatch(source, /setWebViewClient/);
  assert.match(source, /private val PAGE_BRIDGE_SCRIPT =/);
  assert.doesNotMatch(source, /private const val SAFE_AREA_DOCUMENT_START_SCRIPT =/);
  assert.match(
    source,
    /override fun onResume\(\) \{\s*super\.onResume\(\)\s*activityResumed = true\s*NativeMessagingRuntime\.setForeground\(true\)\s*applyWebViewSafeArea\(\)\s*mainWebView\?\.let \{ ViewCompat\.requestApplyInsets\(it\) \}\s*emitPendingDeepLink\(\)/,
  );
  assert.match(source, /override fun onPause\(\) \{\s*activityResumed = false\s*NativeMessagingRuntime\.setForeground\(false\)\s*super\.onPause\(\)/);
});

test("MainActivity allows mixed content only for an explicitly allowed debug HTTP backend", () => {
  const policy = resolveAndroidTransportPolicy("http://dev-api.example.test:8080", { buildProfile: "debug" });
  const source = renderMainActivitySource(policy);

  assert.match(source, /MIXED_CONTENT_ALWAYS_ALLOW/);
  assert.doesNotMatch(source, /MIXED_CONTENT_NEVER_ALLOW/);
});

test("background messaging declares one private specialUse service and permissions", () => {
  const manifest = patchManifest(MANIFEST_FIXTURE);
  assert.equal(patchManifest(manifest), manifest);
  for (const permission of ["FOREGROUND_SERVICE", "FOREGROUND_SERVICE_SPECIAL_USE", "REQUEST_IGNORE_BATTERY_OPTIMIZATIONS"]) {
    assert.equal(manifest.split(`android:name="android.permission.${permission}"`).length - 1, 1);
  }
  assert.equal(manifest.split('android:name=".BackgroundMessagingService"').length - 1, 1);
  assert.match(manifest, /<service android:name="\.BackgroundMessagingService" android:exported="false" android:foregroundServiceType="specialUse">/);
  assert.match(manifest, /android\.app\.PROPERTY_SPECIAL_USE_FGS_SUBTYPE/);
  assert.match(manifest, /Maintain the authenticated real-time message connection while the user enables background message notifications\./);
  assert.doesNotMatch(manifest, /BOOT_COMPLETED|WAKE_LOCK|foregroundServiceType="(?:dataSync|remoteMessaging)"/);
});

test("only authorized cloud messaging is restored after task removal or process death", () => {
  const source = renderBackgroundMessagingServiceSource();
  assert.match(source, /CHANNEL_ID = "t2_background_messages"/);
  assert.match(source, /NOTIFICATION_ID = -\d+/);
  assert.match(source, /NotificationManager\.IMPORTANCE_LOW/);
  assert.match(source, /setSound\(null, null\)/);
  assert.match(source, /enableVibration\(false\)/);
  assert.match(source, /setContentTitle\("Tango for Two"\)/);
  assert.match(source, /setContentText\("后台接收消息"\)/);
  assert.match(source, /Intent\(this, MainActivity::class\.java\)/);
  assert.match(source, /setSilent\(true\)/);
  assert.match(source, /FOREGROUND_SERVICE_TYPE_SPECIAL_USE/);
  assert.match(source, /return if \(onlineWanted\) START_STICKY else START_NOT_STICKY/);
  const taskRemoved = source.match(/onTaskRemoved\(rootIntent: Intent\?\) \{([\s\S]*?)\n  \}/)?.[1];
  assert.match(taskRemoved, /wanted = false\s*if \(!onlineWanted\)/);
  assert.match(taskRemoved, /if \(!running && OnlinePushRegistration\.binding\(this\) != null\) startMessaging\(\)\s*else stopSelf\(\)/);
  assert.match(source, /onStartCommand\(intent: Intent\?, flags: Int, startId: Int\): Int = startMessaging\(\)/);
  assert.doesNotMatch(taskRemoved, /onlineWanted\s*=\s*false|requestStart\(/);
  assert.match(source, /onDestroy\(\) \{\s*running = false\s*launchPending = false\s*if \(NativeMessagingRuntime\.ready\) NativeMessagingRuntime\.setServiceRunning\(false\)\s*OnlinePushConnection\.stop\(\)\s*stopForeground\(STOP_FOREGROUND_REMOVE\)/);
  assert.doesNotMatch(source, /WakeLock|BOOT_COMPLETED|fetch\(|HttpClient|SharedPreferences|System\.loadLibrary/);
  assert.match(renderMainActivitySource(), /NativeMessagingRuntime\.activityReady\(applicationContext\)/);
});

test("native credential records are encrypted, atomic and excluded from backup", () => {
  const source = renderNativeCredentialStoreSource();
  assert.match(source, /KeyStore\.getInstance\("AndroidKeyStore"\)/);
  assert.match(source, /AES\/GCM\/NoPadding/);
  assert.match(source, /context\.noBackupFilesDir/);
  assert.match(source, /AtomicFile\(/);
  assert.match(source, /target\.finishWrite\(stream\)/);
  assert.match(source, /target\.failWrite\(it\)/);
  assert.match(source, /stream\.write\(encrypted\)/);
  assert.match(source, /@Keep\s+object NativeCredentialStore/);
  assert.match(source, /writeEncrypted\(onlineFile\(context\), ONLINE_ALIAS, ONLINE_AAD, plaintext\)/);
  assert.match(source, /readEncrypted\(onlineFile\(context\), ONLINE_ALIAS, ONLINE_AAD\)/);
  assert.doesNotMatch(source, /SharedPreferences|Log\.|println|putExtra|writeText/);
});

test("message cleanup keeps the foreground service and cancels the exact notification tag", () => {
  const source = renderBackgroundMessagingServiceSource();
  assert.match(source, /@Keep\s+object NativeMessagingRuntime/);
  assert.match(source, /@JvmStatic\s+fun clearMessageNotifications\(context: android\.content\.Context\): Boolean/);
  assert.match(source, /for \(notification in manager\.activeNotifications\) \{\s*(?:\/\/[^\n]*\n\s*)?if \(notification\.id >= 0\) manager\.cancel\(notification\.tag, notification\.id\)/);
  assert.doesNotMatch(source, /cancelAll|getString\(|\.extras|resolveObject/);
  const delivery = readFileSync(new URL("../src-tauri/src/android_delivery.rs", import.meta.url), "utf8");
  assert.match(delivery, /android_credentials::clear_message_notifications\(\)/);
  assert.doesNotMatch(delivery, /\.active\(\)|remove_active|remove_all_active/);
});

test("native messaging bridge gates start but always permits stop", () => {
  const source = renderMainActivitySource();
  assert.match(source, /fun setBackgroundMessagingEnabled\(enabled: Boolean\): Boolean/);
  assert.match(source, /if \(!enabled\) \{\s*BackgroundMessagingService\.requestStop\(this\)/);
  assert.match(source, /areNotificationsEnabled\(\)[\s\S]*?POST_NOTIFICATIONS[\s\S]*?BackgroundMessagingService\.requestStop\(this\)\s*false/);
  assert.match(source, /else if \(!activityResumed\) \{\s*BackgroundMessagingService\.running/);
  assert.match(source, /BackgroundMessagingService\.requestStart\(this\)/);
  assert.match(source, /catch \(_: Exception\) \{ false \}/);
  assert.match(source, /onPause\(\) \{\s*activityResumed = false/);
  assert.match(source, /if \(isFinishing\) updateBackgroundMessaging\(false\)/);
});

test("background-run bridge reports the real exemption and opens settings only on request", () => {
  const source = renderMainActivitySource();
  assert.match(source, /fun getBackgroundRunStatus\(\): String/);
  assert.match(source, /put\("unrestricted", isIgnoringBatteryOptimizations\(\)\)/);
  assert.match(source, /PowerManager\)\.isIgnoringBatteryOptimizations\(packageName\)/);
  assert.match(source, /listOf\("xiaomi", "redmi", "poco"\)/);
  assert.match(source, /fun openBackgroundRunSettings\(\): Boolean = openBatteryOptimizationSettings\(\)/);
  // 标准请求优先，实际页面由系统决定；失败才退回列表与应用信息。
  assert.match(source, /Settings\.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, packageUri\),\s*Intent\(Settings\.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS\),\s*Intent\(Settings\.ACTION_APPLICATION_DETAILS_SETTINGS, packageUri\)/);
  assert.doesNotMatch(source, /resolveActivity|com\.miui\.|setComponent|ComponentName/);
  assert.match(source, /window\.dispatchEvent\(new Event\('t2-native-resume'\)\)/);
});

test("the online contact settings open the actual role notification channel", () => {
  const activity = renderMainActivitySource();
  const source = renderAndroidOnlinePushSource(resolveAndroidTransportPolicy("https://t2.example.test"));
  assert.match(activity, /fun openOnlineContactNotificationSettings\(\)/);
  assert.match(activity, /OnlinePushRegistration\.ensureChannel\(applicationContext\)\s+if \(openNotificationSettings\(Intent\(Settings\.ACTION_CHANNEL_NOTIFICATION_SETTINGS\)\s+\.putExtra\(Settings\.EXTRA_APP_PACKAGE, packageName\)\s+\.putExtra\(Settings\.EXTRA_CHANNEL_ID, OnlinePushRegistration\.CHANNEL\)\)\) return@runOnUiThread\s+\}\s+openOnlinePushNotificationSettings\(\)/);
  assert.match(activity, /Settings\.ACTION_APP_NOTIFICATION_SETTINGS[\s\S]*?Settings\.ACTION_APPLICATION_DETAILS_SETTINGS/);
  assert.match(source, /const val CHANNEL = "t2_online_contacts"/);
  assert.match(source, /fun ensureChannel\(context: Context\)[\s\S]*?createNotificationChannel\(NotificationChannel\(CHANNEL, "角色主动联系", NotificationManager\.IMPORTANCE_DEFAULT\)\)/);
});

test("repeated service starts coalesce and pending stops wait for foreground registration", () => {
  const source = renderBackgroundMessagingServiceSource();
  assert.match(source, /if \(online\) onlineWanted = true else wanted = true\s*if \(running && !online\) return true\s*if \(launchPending\) return true\s*launchPending = true/);
  assert.match(source, /if \(!launchPending \|\| running\) context\.stopService/);
  assert.match(source, /startForeground\(NOTIFICATION_ID, notification\)[\s\S]*?running = true\s*launchPending = false\s*if \(NativeMessagingRuntime\.ready\) NativeMessagingRuntime\.setServiceRunning\(true\)\s*if \(!onlineWanted\) onlineWanted = OnlinePushRegistration\.restore\(this\)\s*if \(onlineWanted\) OnlinePushConnection\.start\(this\)\s*if \(!wanted && !onlineWanted\) \{\s*OnlinePushRegistration\.debugStage\(this, "service_stopped_inactive"\)\s*stopSelf\(\)/);
  assert.match(source, /if \(wanted \|\| onlineWanted\) return true/);
  assert.equal((source.match(/context\.startForegroundService\(service\)/g) || []).length, 1);
});

test("online Android reminders resolve WSS from the packaged directory and restart on the default network", () => {
  const policy = resolveAndroidTransportPolicy("https://t2.example.test");
  const source = renderAndroidOnlinePushSource(policy);
  assert.match(source, /private val root = "https:\/\/t2\.example\.test"/);
  assert.match(source, /root \+ "\/api\/public\/official-services"/);
  assert.match(source, /"wss:\/\/" \+ host \+ "\/api\/push\/android-stream"/);
  assert.match(source, /candidate\.removeSuffix\(suffix\)\.split/);
  assert.match(source, /registerDefaultNetworkCallback\(callback\)/);
  assert.match(source, /if \(socket === webSocket && session === activeSession/);
  assert.match(source, /if \(previous\.has\(event\)\)/);
  assert.match(source, /NativeCredentialStore\.writeOnlinePush\(context, credential\)/);
  assert.match(source, /NativeCredentialStore\.readOnlinePush\(context\)/);
  assert.match(source, /NativeCredentialStore\.clearOnlinePush\(context\)/);
  assert.match(source, /credential\.optString\("binding"\) != expected/);
  assert.match(source, /FLAG_DEBUGGABLE != 0\) \{\s*android\.util\.Log\.i\("T2OnlinePush", stage\)/);
  assert.match(source, /val lockScreenNotice = NotificationCompat\.Builder[\s\S]*?\.setContentText\("有一条新消息"\)[\s\S]*?\.setPublicVersion\(lockScreenNotice\)/);
  assert.doesNotMatch(source, /firebase|Firebase/);
});

test("notification click override preserves source JSON and only recovers the navigation target", () => {
  const source = patchNotificationClickPayload(NOTIFICATION_CLICK_FIXTURE);
  assert.match(source, /if \(notification\.sourceJson\.isNullOrBlank\(\)\)/);
  assert.match(source, /invoke\.getArgs\(\)\.optJSONObject\("extra"\)\?\.optJSONObject\("t2Target"\)/);
  assert.match(source, /notification\.sourceJson = JSObject\(\)\.put\("extra", JSObject\(\)\.apply/);
  assert.match(source, /target\?\.let \{ put\("t2Target", it\) \}/);
  assert.doesNotMatch(source, /notification\.extra/);
  assert.doesNotMatch(source, /notification\.(body|title)|put\("(?:body|title)"/);
  assert.equal(patchNotificationClickPayload(source), source);
  assert.throws(() => patchNotificationClickPayload("upstream changed"), /click payload changed/);
  assert.throws(() => patchNotificationClickPayload(NOTIFICATION_CLICK_FIXTURE.repeat(2)), /click payload changed/);
});
