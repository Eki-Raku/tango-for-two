import type { Config } from "@react-router/dev/config";
import { frontendBuildDirectory } from "./scripts/build-target.mjs";

export default {
  buildDirectory: frontendBuildDirectory(),
  ssr: false,
} satisfies Config;
