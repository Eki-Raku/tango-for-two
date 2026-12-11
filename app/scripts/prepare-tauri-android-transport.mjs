import { applicationIdentifier, androidPackagePath } from "./application-identity.mjs";
import { renderMainActivitySource } from "./android-main-activity.mjs";
import { execFileSync } from "node:child_process";
import { renderAndroidOnlinePushSource } from "./android-online-push.mjs";
import { renderBackgroundMessagingServiceSource } from "./android-messaging-service.mjs";
import { renderNativeCredentialStoreSource } from "./android-credential-store.mjs";
import { appUpdatePaths, appUpdateProvider, appUpdateQueries, appUpdateSource } from "./android-app-update.mjs";
export { renderMainActivitySource } from "./android-main-activity.mjs";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveFrontendBackendUrl } from "../../frontend/scripts/frontend-backend-config.mjs";
import { officialRoot } from "./official-root.mjs";


const scriptDirectory = resolve(fileURLToPath(new URL(".", import.meta.url)));
const defaultAndroidAppRoot = resolve(scriptDirectory, "../src-tauri/gen/android/app");
const defaultAndroidIconRoot = resolve(scriptDirectory, "../src-tauri/icons/android");

const CLEAR_TEXT_LINE = (allowed, indent) => `${indent}manifestPlaceholders["usesCleartextTraffic"] = "${allowed ? "true" : "false"}"`;

/** 保留上游点击载荷，仅在缺失时补导航身份，拒绝静默适配未知上游。 */
export function patchNotificationClickPayload(source) {
  const anchor = `fun show(invoke: Invoke) {
    val notification = invoke.parseArgs(Notification::class.java)`;
  const replacement = `${anchor}
    if (notification.sourceJson.isNullOrBlank()) {
      val target = invoke.getArgs().optJSONObject("extra")?.optJSONObject("t2Target")
      notification.sourceJson = JSObject().put("extra", JSObject().apply {
        target?.let { put("t2Target", it) }
      }).toString()
    }`;
  if (source.includes(replacement)) return source;
  if (source.split(anchor).length !== 2) {
    throw new Error("Notification 2.3.3 click payload changed; review the upstream contract before building");
  }
  return source.replace(anchor, replacement);
}

const NATIVE_NOTIFICATION_SUBMISSION = `package app.tauri.notification

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationManagerCompat
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import org.json.JSONObject

object T2NotificationSubmission {
  @JvmStatic
  fun showT2Message(activity: Activity, id: Int, title: String, body: String, group: String, target: String): Boolean {
    val plugin = NotificationPlugin.instance ?: return false
    if (!NotificationManagerCompat.from(activity).areNotificationsEnabled()) return false
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
        activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false
    val source = JSObject().put("extra", JSObject().put("t2Target", JSONObject(target)))
    val args = JSObject().put("id", id).put("title", title).put("body", body)
      .put("group", group).put("autoCancel", true).put("sourceJson", source.toString()).toString()
    var posted = false
    plugin.show(Invoke(0, "show", 1, 2, { callback, value ->
      posted = callback == 1L && value.toIntOrNull() == id
    }, args, plugin.jsonMapper()))
    return posted
  }
}
`;

/** 在生成工程覆盖单个Kotlin源文件，不修改Cargo registry或复制整个插件。 */
function prepareNotificationClickOverride(androidRoot, dryRun) {
  const settingsPath = resolve(androidRoot, "tauri.settings.gradle");
  let pluginRoot;
  if (existsSync(settingsPath)) {
    const settings = readFileSync(settingsPath, "utf8");
    const matches = [...settings.matchAll(/project\(':tauri-plugin-notification'\)\.projectDir = new File\(("[^"]+")\)/g)];
    if (matches.length !== 1) throw new Error("Unable to locate the generated notification plugin project");
    pluginRoot = JSON.parse(matches[0][1]);
  } else {
    // 首次beforeBuild早于Tauri生成settings；只读取本地锁定依赖，不下载。
    const metadata = JSON.parse(execFileSync("cargo", ["metadata", "--locked", "--offline",
      "--filter-platform", "aarch64-linux-android", "--format-version", "1"], {
      cwd: resolve(scriptDirectory, "../src-tauri"), encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
    }));
    const plugins = metadata.packages.filter((pkg) => pkg.name === "tauri-plugin-notification");
    if (plugins.length !== 1 || plugins[0].version !== "2.3.3") {
      throw new Error("Notification plugin version changed; review the click payload override before building");
    }
    pluginRoot = resolve(dirname(plugins[0].manifest_path), "android");
  }
  if (!/tauri-plugin-notification-2\.3\.3[\\/]android$/.test(pluginRoot)) {
    throw new Error("Notification plugin version changed; review the click payload override before building");
  }
  const source = readFileSync(resolve(pluginRoot, "src/main/java/NotificationPlugin.kt"), "utf8");
  const patched = patchNotificationClickPayload(source);
  const rootGradle = resolve(androidRoot, "build.gradle.kts");
  const gradle = readFileSync(rootGradle, "utf8");
  const marker = "// T2 notification click payload override";
  const block = String.raw`
${marker}
project(":tauri-plugin-notification") {
    pluginManager.withPlugin("com.android.library") {
        val upstream = file("src/main/AndroidManifest.xml").readText()
        val manifest = upstream
            .replace(Regex("""\s*<receiver\s+android:name="app\.tauri\.notification\.LocalNotificationRestoreReceiver"[\s\S]*?</receiver>"""), "")
            .replace(Regex("""\s*<uses-permission\s+android:name="android\.permission\.RECEIVE_BOOT_COMPLETED"\s*/>"""), "")
        check(!manifest.contains("BOOT_COMPLETED") && !manifest.contains("LocalNotificationRestoreReceiver")) {
            "Notification plugin boot receiver changed; review its manifest before building"
        }
        val generated = rootProject.file("t2-notification-click/AndroidManifest.xml")
        if (!generated.exists() || generated.readText() != manifest) generated.writeText(manifest)
        extensions.getByType<com.android.build.gradle.LibraryExtension>().sourceSets.getByName("main").manifest.srcFile(generated)
    }
    tasks.withType<org.jetbrains.kotlin.gradle.tasks.KotlinCompile>().configureEach {
        exclude("**/NotificationPlugin.kt")
        source(rootProject.file("t2-notification-click"))
    }
}
`;
  const files = [
    [resolve(androidRoot, "t2-notification-click/T2NotificationPlugin.kt"), patched],
    [resolve(androidRoot, "t2-notification-click/T2NotificationSubmission.kt"), NATIVE_NOTIFICATION_SUBMISSION],
    [resolve(androidRoot, "app/t2-notification-jni.pro"), `-keep class app.tauri.notification.T2NotificationSubmission {
  public static boolean showT2Message(android.app.Activity, int, java.lang.String, java.lang.String, java.lang.String, java.lang.String);
}
`],
    [rootGradle, gradle.includes(marker)
      ? gradle.replace(/\n\/\/ T2 notification click payload override\nproject\(":tauri-plugin-notification"\) \{[\s\S]*?\n\}\n?/, block)
      : gradle + block],
  ];
  const changes = [];
  for (const [path, content] of files) {
    if (existsSync(path) && readFileSync(path, "utf8") === content) continue;
    changes.push(relative(androidRoot, path).split(sep).join("/"));
    if (!dryRun) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content, "utf8");
    }
  }
  return changes;
}

function androidBuildProfileFromEnvironment() {
  if (String(process.env.TAURI_ENV_DEBUG).toLowerCase() === "true") return "debug";
  if (String(process.env.TAURI_ENV_DEBUG).toLowerCase() === "false") return "release";
  const profile = String(process.env.TAURI_ENV_PROFILE || process.env.PROFILE || "").toLowerCase();
  if (profile === "debug" || profile === "development") return "debug";
  return "release";
}

function normalizeAndroidBackendHost(hostname) {
  return String(hostname || "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
}

function isLoopbackAndroidBackendHost(hostname) {
  const host = normalizeAndroidBackendHost(hostname);
  return host === "localhost"
    || host.endsWith(".localhost")
    || /^127(?:\.|$)/.test(host)
    || host === "::1"
    || /^::(?:ffff:)?7f[0-9a-f]{2}:/.test(host);
}

export function resolveAndroidTransportPolicy(rawBackendUrl, { buildProfile = "release" } = {}) {
  let backendUrl;
  try {
    backendUrl = new URL(String(rawBackendUrl || "").trim());
  } catch {
    throw new Error("VITE_T2_BACKEND_URL must be an absolute HTTP(S) URL for Android builds");
  }
  if (backendUrl.protocol !== "http:" && backendUrl.protocol !== "https:") {
    throw new Error("VITE_T2_BACKEND_URL must be an absolute HTTP(S) URL for Android builds");
  }
  const backendHost = normalizeAndroidBackendHost(backendUrl.hostname);
  if (!backendHost || isLoopbackAndroidBackendHost(backendHost)) {
    throw new Error("VITE_T2_BACKEND_URL must use a non-loopback Android backend host");
  }

  const normalizedProfile = String(buildProfile || "release").toLowerCase();
  const isDebug = normalizedProfile === "debug" || normalizedProfile === "development";
  const usesHttp = backendUrl.protocol === "http:";
  if (usesHttp && !isDebug) {
    throw new Error("Android release builds require an HTTPS backend");
  }
  return {
    backendHost,
    backendOrigin: backendUrl.origin,
    backendProtocol: backendUrl.protocol,
    allowDebugCleartext: usesHttp,
    allowReleaseCleartext: false,
  };
}

function findBlock(source, marker) {
  const blockStart = source.indexOf(marker);
  const braceStart = source.indexOf("{", blockStart);
  if (blockStart < 0 || braceStart < 0) {
    throw new Error(`Unable to find Android Gradle block: ${marker}`);
  }
  let depth = 0;
  for (let index = braceStart; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    if (source[index] === "}") depth -= 1;
    if (depth === 0) return { blockStart, braceStart, blockEnd: index };
  }
  throw new Error(`Unable to parse Android Gradle block: ${marker}`);
}

function setBlockCleartext(source, marker, allowed, indent) {
  const { blockStart, braceStart, blockEnd } = findBlock(source, marker);
  const block = source.slice(blockStart, blockEnd + 1)
    .replace(/^\s*manifestPlaceholders\["usesCleartextTraffic"\]\s*=\s*"(?:true|false)"\s*\n/gm, "");
  const normalized = block.replace("{", `{\n${CLEAR_TEXT_LINE(allowed, indent)}\n`);
  return `${source.slice(0, blockStart)}${normalized}${source.slice(blockEnd + 1)}`;
}

export function patchGradle(source, policy) {
  let updated = setBlockCleartext(source, "defaultConfig", false, "        ");
  updated = setBlockCleartext(updated, 'getByName("debug")', policy.allowDebugCleartext, "            ");
  updated = setBlockCleartext(updated, 'getByName("release")', policy.allowReleaseCleartext, "            ");
  if (!updated.includes("// T2 Android online stream")) {
    updated += '\n// T2 Android online stream\ndependencies {\n'
      + '    implementation("com.squareup.okhttp3:okhttp:4.12.0")\n}\n';
  }
  return updated;
}

export function renderNetworkSecurityConfig(policy) {
  const developmentHost = policy.allowDebugCleartext
    ? `\n    <domain-config cleartextTrafficPermitted="true">\n        <domain includeSubdomains="false">${policy.backendHost}</domain>\n    </domain-config>`
    : "";
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- Generated by scripts/prepare-tauri-android-transport.mjs. -->
<network-security-config>
    <base-config cleartextTrafficPermitted="false" />${developmentHost}
</network-security-config>
`;
}

export function renderReleaseNetworkSecurityConfig() {
  return renderNetworkSecurityConfig({
    allowDebugCleartext: false,
    backendHost: "",
  });
}

const DEEP_LINK_INTENT_FILTER = `
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="t2" />
            </intent-filter>`;

export function patchManifest(source) {
  let updated = source.replace(
    /\s+android:usesCleartextTraffic="(?:true|false|\$\{usesCleartextTraffic\})"/g,
    "",
  ).replace(
    /\s+android:(?:networkSecurityConfig|allowBackup|fullBackupContent|dataExtractionRules)="[^"]+"/g,
    "",
  );
  updated = updated.replace(
    /<application(\s[^>]*)?>/,
    (match) => match.replace(
      ">",
      ' android:usesCleartextTraffic="${usesCleartextTraffic}" android:networkSecurityConfig="@xml/network_security_config"'
      + ' android:allowBackup="false" android:fullBackupContent="false" android:dataExtractionRules="@xml/t2_data_extraction_rules">',
    ),
  );
  updated = updated.replace(/<activity\b[^>]*android:name="\.MainActivity"[^>]*>/, (tag) =>
    tag.replace(/\s+android:windowSoftInputMode="[^"]*"/, "").replace(
      ">", ' android:windowSoftInputMode="adjustResize">',
    ));
  for (const permission of ["FOREGROUND_SERVICE", "FOREGROUND_SERVICE_SPECIAL_USE", "REQUEST_IGNORE_BATTERY_OPTIMIZATIONS", "ACCESS_NETWORK_STATE", "REQUEST_INSTALL_PACKAGES"]) {
    if (!updated.includes(`android:name="android.permission.${permission}"`)) {
      updated = updated.replace(/<application\b/, `<uses-permission android:name="android.permission.${permission}" />\n  <application`);
    }
  }
  if (!updated.includes('android:name=".T2UpdateFileProvider"')) {
    updated = updated.replace("</application>", `${appUpdateProvider}\n  </application>`);
    updated = updated.replace("</manifest>", `${appUpdateQueries}\n</manifest>`);
  }
  if (!updated.includes('android:name=".BackgroundMessagingService"')) {
    updated = updated.replace("</application>", `  <service android:name=".BackgroundMessagingService" android:exported="false" android:foregroundServiceType="specialUse">
      <property android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE" android:value="Maintain the authenticated real-time message connection while the user enables background message notifications." />
    </service>
  </application>`);
  }
  updated = updated.replace(/\s*<intent-filter>[\s\S]*?<\/intent-filter>/g, (filter) =>
    filter.includes('android:scheme="t2"') ? "" : filter);
  updated = updated.replace(
    /(<activity[\s\S]*?android:name="\.MainActivity"[\s\S]*?)(\s*<\/activity>)/,
    `$1${DEEP_LINK_INTENT_FILTER}$2`,
  );
  if (!updated.includes('android:usesCleartextTraffic="${usesCleartextTraffic}"')) {
    throw new Error("Unable to attach the Android cleartext build placeholder");
  }
  if (!updated.includes('android:networkSecurityConfig="@xml/network_security_config"')) {
    throw new Error("Unable to attach the Android network security config");
  }
  if (!updated.includes('android:scheme="t2"')) {
    throw new Error("Unable to register the game Android deep-link scheme");
  }
  return updated;
}

export function renderDataExtractionRules() {
  const domains = ["root", "file", "database", "sharedpref", "external",
    "device_root", "device_file", "device_database", "device_sharedpref"];
  const exclusions = domains.map(domain => `        <exclude domain="${domain}" path="." />`).join("\n");
  return `<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
    <cloud-backup>
${exclusions}
    </cloud-backup>
    <device-transfer>
${exclusions}
    </device-transfer>
</data-extraction-rules>
`;
}


function isAndroidBuildContext(platform) {
  return String(platform || "").toLowerCase().includes("android");
}

function collectIconFiles(root, prefix = "") {
  const files = [];
  for (const entry of readdirSync(resolve(root, prefix), { withFileTypes: true })) {
    const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...collectIconFiles(root, relativePath));
    } else if (entry.isFile()) {
      files.push(relativePath);
    }
  }
  return files;
}

export function syncAndroidLauncherIcons({
  iconSourceRoot = defaultAndroidIconRoot,
  androidResRoot,
  dryRun = false,
} = {}) {
  if (!existsSync(iconSourceRoot)) {
    throw new Error(`Governed Android launcher iconset is missing: ${iconSourceRoot}`);
  }
  if (!androidResRoot) {
    throw new Error("Android resource root is required for launcher icon synchronization");
  }

  const iconFiles = collectIconFiles(iconSourceRoot);
  if (
    !iconFiles.includes("mipmap-mdpi/ic_launcher.png")
    || !iconFiles.includes("drawable/ic_launcher_foreground.xml")
  ) {
    throw new Error("Governed Android launcher iconset is incomplete");
  }

  const changes = [];
  for (const relativePath of iconFiles) {
    const sourcePath = resolve(iconSourceRoot, relativePath);
    const targetPath = resolve(androidResRoot, relativePath);
    const sourceBytes = readFileSync(sourcePath);
    const targetBytes = existsSync(targetPath) ? readFileSync(targetPath) : null;
    if (targetBytes?.equals(sourceBytes)) continue;
    changes.push(relativePath);
    if (!dryRun) {
      mkdirSync(dirname(targetPath), { recursive: true });
      copyFileSync(sourcePath, targetPath);
    }
  }

  const governedForegroundPath = resolve(iconSourceRoot, "drawable/ic_launcher_foreground.xml");
  const governedForegroundBytes = readFileSync(governedForegroundPath);
  const androidResourceEntries = existsSync(androidResRoot)
    ? readdirSync(androidResRoot, { withFileTypes: true })
    : [];
  for (const entry of androidResourceEntries) {
    if (!entry.isDirectory() || !/^drawable-.+/.test(entry.name)) continue;
    const relativePath = `${entry.name}/ic_launcher_foreground.xml`;
    const targetPath = resolve(androidResRoot, relativePath);
    if (!existsSync(targetPath) || readFileSync(targetPath).equals(governedForegroundBytes)) continue;
    changes.push(relativePath);
    if (!dryRun) copyFileSync(governedForegroundPath, targetPath);
  }
  return changes;
}

export function prepareTauriAndroidTransport({
  force = false,
  dryRun = false,
  androidAppRoot = defaultAndroidAppRoot,
  iconSourceRoot = defaultAndroidIconRoot,
  backendUrl,
  buildProfile = androidBuildProfileFromEnvironment(),
  platform = process.env.TAURI_ENV_PLATFORM,
} = {}) {
  if (!force && !isAndroidBuildContext(platform)) {
    return { applied: false, reason: "not-android-context" };
  }
  if (!existsSync(androidAppRoot)) {
    return { applied: false, reason: "android-project-missing" };
  }

  const source = backendUrl || (buildProfile === "release" ? officialRoot() : resolveFrontendBackendUrl());
  const policy = resolveAndroidTransportPolicy(source, { buildProfile });
  const paths = {
    gradle: resolve(androidAppRoot, "build.gradle.kts"),
    manifest: resolve(androidAppRoot, "src/main/AndroidManifest.xml"),
    activity: resolve(androidAppRoot, `src/main/java/${androidPackagePath}/MainActivity.kt`),
    service: resolve(androidAppRoot, `src/main/java/${androidPackagePath}/BackgroundMessagingService.kt`),
    onlinePush: resolve(androidAppRoot, `src/main/java/${androidPackagePath}/OnlinePushConnection.kt`),
    credentials: resolve(androidAppRoot, `src/main/java/${androidPackagePath}/NativeCredentialStore.kt`),
    updater: resolve(androidAppRoot, `src/main/java/${androidPackagePath}/NativeAppUpdate.kt`),
    updatePaths: resolve(androidAppRoot, "src/main/res/xml/t2_update_paths.xml"),
    network: resolve(androidAppRoot, "src/main/res/xml/network_security_config.xml"),
    debugNetwork: resolve(androidAppRoot, "src/debug/res/xml/network_security_config.xml"),
    backupRules: resolve(androidAppRoot, "src/main/res/xml/t2_data_extraction_rules.xml"),
  };
  if (!existsSync(paths.activity)) {
    throw new Error(`Android MainActivity is missing; initialize the project with identifier ${applicationIdentifier} before building`);
  }
  const replacements = [
    [paths.gradle, (source) => patchGradle(source, policy)],
    [paths.manifest, patchManifest],
    [paths.activity, () => renderMainActivitySource(policy)],
    [paths.service, () => renderBackgroundMessagingServiceSource()],
    [paths.onlinePush, () => renderAndroidOnlinePushSource(policy)],
    [paths.credentials, () => renderNativeCredentialStoreSource()],
    [paths.updater, () => appUpdateSource],
    [paths.updatePaths, () => appUpdatePaths],
    [paths.network, () => renderReleaseNetworkSecurityConfig()],
    [paths.debugNetwork, () => renderNetworkSecurityConfig(policy)],
    [paths.backupRules, renderDataExtractionRules],
  ];
  const changes = [];
  changes.push(...prepareNotificationClickOverride(resolve(androidAppRoot, ".."), dryRun)
    .map((path) => `../${path}`));
  for (const [path, transform] of replacements) {
    const existing = existsSync(path) ? readFileSync(path, "utf8") : "";
    if (!existing && ![paths.network, paths.debugNetwork, paths.backupRules, paths.service, paths.credentials, paths.onlinePush, paths.updater, paths.updatePaths].includes(path)) continue;
    const updated = transform(existing);
    if (updated === existing) continue;
    changes.push(relative(androidAppRoot, path).split(sep).join("/"));
    if (!dryRun) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, updated, "utf8");
    }
  }
  const androidResRoot = resolve(androidAppRoot, "src/main/res");
  changes.push(
    ...syncAndroidLauncherIcons({ iconSourceRoot, androidResRoot, dryRun })
      .map((relativePath) => `src/main/res/${relativePath}`),
  );
  return { applied: true, changes, policy };
}

const entryUrl = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (import.meta.url === entryUrl) {
  try {
    const result = prepareTauriAndroidTransport();
    if (result.applied) {
      const label = result.changes.length ? `patched ${result.changes.join(", ")}` : "already up to date";
      console.log(`[prepare-tauri-android-transport] ${label}`);
    } else {
      console.log(`[prepare-tauri-android-transport] skipped (${result.reason})`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
