/**
 * Transfers an outstanding first-paint loading obligation to the latest
 * request in a lane. A focus/SSE refresh may supersede the initial request,
 * but the spinner still belongs to whichever request is now authoritative.
 */
export class LatestScheduleLoadingOwner {
  private owner: AbortController | null = null;
  private loading = false;

  get isLoading(): boolean {
    return this.loading;
  }

  begin(controller: AbortController, requestInitialLoading: boolean): boolean {
    this.owner = controller;
    if (!requestInitialLoading) return false;
    const shouldStartLoading = !this.loading;
    this.loading = true;
    return shouldStartLoading;
  }

  finish(controller: AbortController): boolean {
    if (this.owner !== controller) return false;
    this.owner = null;
    if (!this.loading) return false;
    this.loading = false;
    return true;
  }

  reset(): boolean {
    this.owner = null;
    const shouldClearLoading = this.loading;
    this.loading = false;
    return shouldClearLoading;
  }
}
