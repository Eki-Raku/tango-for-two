/** Keep the loaded client identity and published metadata on the same strict value. */
export function resolveBuildCommit(value = process.env.T2_BUILD_COMMIT) {
  const commit = value || "unknown";
  if (commit !== "unknown" && !/^[0-9a-f]{40}$/.test(commit)) {
    throw new Error("T2_BUILD_COMMIT must be a full lowercase commit or unknown");
  }
  return commit;
}
