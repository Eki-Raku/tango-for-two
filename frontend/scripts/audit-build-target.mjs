import { readdir, readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { frontendBuildDirectory, frontendBuildTarget } from "./build-target.mjs";

const consoleModule = /\/app\/(?:pages\/Console\/|pages\/Settings\/ConsoleSettingsPanels\.tsx|features\/settings\/(?:AccessManagement|ConsoleDiagnostics|ConsoleModelSections|DevelopmentClockSection|GatewayConnectionSection|ManagedModels|ModelCatalogBrowser|ModelDeletionDialog|PackageCodeAdministration|StorageSettingsSection|UserManagement)\.tsx)/;
const retiredModule = /\/app\/components\/layout\/CompanionDossierDrawer\.tsx$/;
const consoleEndpoint = /\/(?:api\/)?(?:admin\/|owner\/|system\/(?:integrity(?:\/|\b)|local-owned-report\b|development-clock(?:\/|\b)|debug\/event-chain\b))/;

export function auditRenderedModules(target, files) {
  frontendBuildTarget(target);
  const leaked = files.map(file => file.replace(/\\/g, "/")).filter(file => consoleModule.test(file) || retiredModule.test(file));
  if (leaked.length) throw new Error(`[${target}] Rendered forbidden modules: ${leaked.join(", ")}`);
}

async function textFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  return (await Promise.all(entries.map(entry => {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) return textFiles(path);
    return entry.isFile() && [".html", ".js", ".json", ".map", ".mjs"].includes(extname(path)) ? [path] : [];
  }))).flat();
}

export async function auditFrontendArtifact(target, output) {
  frontendBuildTarget(target);
  const files = await textFiles(output);
  const scripts = [];
  let routes;
  const expectedIds = ["components/layout/MainLayout", "pages/Chat/Chat", "pages/OnlineGame/OnlineChatRoute", "pages/Settings/Settings"];
  for (const path of files) {
    const text = await readFile(path, "utf8");
    const exposed = text.match(consoleEndpoint)?.[0];
    if (exposed) throw new Error(`[${target}] Forbidden endpoint ${exposed} emitted in ${path}`);
    if (extname(path) === ".js") scripts.push(text);
    const manifest = text.trim().match(/^window\.__reactRouterManifest\s*=\s*(\{.*\});?$/s);
    if (manifest) routes = JSON.parse(manifest[1]).routes;
  }
  if (!routes || !expectedIds.every(id => Object.hasOwn(routes, id))) {
    throw new Error(`[${target}] Route manifest is incomplete`);
  }
  if (Object.values(routes).some(route => /^\/?online(?:\/|$)/.test(route.path ?? ""))
      || Object.hasOwn(routes, "legacy-online-link")
      || Object.hasOwn(routes, "pages/OnlineGame/OnlineGame")
      || scripts.some(script => script.includes("创建线上角色"))) {
    throw new Error("[game-app] Development playground included in release");
  }
  if (Object.keys(routes).some(id => id.startsWith("pages/Console/"))) {
    throw new Error("[game-app] Console routes emitted");
  }
  const deployedEndpoint = "/chat/history";
  if (!scripts.some(text => text.includes(deployedEndpoint))) throw new Error(`[${target}] Expected endpoint absent: ${deployedEndpoint}`);
  console.info(`[build-isolation] target=${target} routes=${Object.keys(routes).length} scanned=${files.length}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const target = frontendBuildTarget(process.argv[2]);
  const frontendRoot = fileURLToPath(new URL("../", import.meta.url));
  await auditFrontendArtifact(target, resolve(frontendRoot, frontendBuildDirectory(target), "client"));
}
