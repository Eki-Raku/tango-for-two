import { applicationIdentifier } from "./application-identity.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const [, , project, target] = process.argv;
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
let ndk = process.env.NDK_HOME || process.env.ANDROID_NDK_HOME;
if (!ndk && sdk && existsSync(join(sdk, "ndk"))) {
  const versions = readdirSync(join(sdk, "ndk")).sort((left, right) => right.localeCompare(left, "en", { numeric: true }));
  ndk = versions.map(version => join(sdk, "ndk", version)).find(path => existsSync(join(path, "source.properties")));
}
if (!ndk) throw new Error("校验 Android 桥接需要已安装的 NDK");

const toolchains = join(ndk, "toolchains/llvm/prebuilt");
const nm = readdirSync(toolchains).map(name => join(toolchains, name, "bin", "llvm-nm")).find(existsSync);
if (!nm) throw new Error("NDK 找不到 llvm-nm");
const javap = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "javap") : "javap";
const library = join(target, "aarch64-linux-android/release/libt2_desktop.so");
const symbols = new Set(execFileSync(nm, ["-D", "--defined-only", library], { encoding: "utf8" })
  .trim().split(/\r?\n/).map(line => line.split(/\s+/).at(-1)));

const packageName = applicationIdentifier;
const context = "Landroid/content/Context;";
const string = "Ljava/lang/String;";
const native = { initialize: `(${context})V`, setForeground: "(Z)V", setServiceRunning: "(Z)V" };
const credential = {
  read: `(${context})${string}`, write: `(${context}${string})Z`, clear: `(${context})Z`,
  readPersonal: `(${context}${string})${string}`, hasPersonal: `(${context}${string})I`,
  writePersonal: `(${context}${string}${string})Z`, deletePersonal: `(${context}${string})Z`,
};
const root = join(project, "app/build/tmp/kotlin-classes");
const variants = readdirSync(root).filter(name => name.endsWith("Release"));
if (!variants.length) throw new Error("未找到 Android 发行版的 Kotlin 编译结果");

function verifySignatures(classpath, className, expected, { requireNative = false, privateMethods = [] } = {}) {
  const output = execFileSync(javap, ["-s", "-p", "-classpath", classpath, className], { encoding: "utf8" });
  const methods = new Map(Array.from(output.matchAll(/^\s+(public|private) static [^\n]+ (\w+)\([^\n]*\);\s*\n\s+descriptor: (\S+)/gm),
    ([declaration, visibility, method, descriptor]) => [method, { visibility, descriptor, native: /\bnative\b/.test(declaration) }]));
  for (const [method, descriptor] of Object.entries(expected)) {
    const compiled = methods.get(method);
    const visibility = privateMethods.includes(method) ? "private" : "public";
    if (!compiled || compiled.visibility !== visibility || compiled.descriptor !== descriptor || (requireNative && !compiled.native)) {
      throw new Error(`Android 桥接签名不符：${className}.${method}`);
    }
  }
}

for (const variant of variants) {
  const classpath = join(root, variant);
  verifySignatures(classpath, `${packageName}.NativeMessagingRuntime`, native, { requireNative: true, privateMethods: ["initialize"] });
  verifySignatures(classpath, `${packageName}.NativeMessagingRuntime`, { clearMessageNotifications: `(${context})Z` });
  verifySignatures(classpath, `${packageName}.NativeCredentialStore`, credential);
  verifySignatures(classpath, `${packageName}.NativeAppUpdate`, {
    installedVersion: `(${context})L${packageName.replaceAll(".", "/")}/NativeAppUpdate$InstalledVersion;`,
    install: `(${context}${string}${string}I)I`,
    openProject: `(${context}${string})Z`,
  });
  const versionClass = `${packageName}.NativeAppUpdate$InstalledVersion`;
  const versionFields = execFileSync(javap, ["-s", "-classpath", classpath, versionClass], { encoding: "utf8" });
  for (const [field, descriptor] of [["name", string], ["code", "I"]]) {
    if (new RegExp(`\\b${field};\\s*\\n\\s+descriptor: (\\S+)`).exec(versionFields)?.[1] !== descriptor) {
      throw new Error(`Android 桥接字段不符：${versionClass}.${field}`);
    }
  }
}
const settings = readFileSync(join(project, "tauri.settings.gradle"), "utf8");
const notificationProjectPath = /project\(':tauri-plugin-notification'\)\.projectDir = new File\(("[^"]+")\)/.exec(settings)?.[1];
if (!notificationProjectPath) throw new Error("未找到 Android 通知插件编译目录");
const notificationClasses = join(JSON.parse(notificationProjectPath), "build/tmp/kotlin-classes/release");
verifySignatures(notificationClasses, "app.tauri.notification.T2NotificationSubmission", { showT2Message: `(Landroid/app/Activity;I${string.repeat(4)})Z` });
for (const method of Object.keys(native)) {
  if (!symbols.has(`Java_${packageName.replaceAll(".", "_")}_NativeMessagingRuntime_${method}`)) {
    throw new Error(`Android 原生库缺少桥接导出：${method}`);
  }
}
console.log(`Android 桥接签名和原生导出已核对，构建变体 ${variants.join(", ")}`);
