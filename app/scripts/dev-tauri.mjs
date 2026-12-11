import { applicationIdentifier } from "./application-identity.mjs";
import cli from "@tauri-apps/cli";

const args = ["dev"];
if (process.platform === "win32") {
  args.push("--config", JSON.stringify({
    identifier: `${applicationIdentifier}.dev`,
    productName: "Tango for Two Dev",
  }));
}
await cli.run([...args, ...process.argv.slice(2)], "npm run dev");
