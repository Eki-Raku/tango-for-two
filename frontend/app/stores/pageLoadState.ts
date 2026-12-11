export type PageLoadStart = {
  loading: boolean;
  refreshing: boolean;
  clearExisting: boolean;
};

export function resolvePageLoadStart(
  loadedRoleId: number | null,
  requestedRoleId: number,
): PageLoadStart {
  const sameLoadedRole = loadedRoleId === requestedRoleId;
  return {
    loading: !sameLoadedRole,
    refreshing: sameLoadedRole,
    clearExisting: !sameLoadedRole,
  };
}
