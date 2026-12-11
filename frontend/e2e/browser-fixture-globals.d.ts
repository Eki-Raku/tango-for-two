export {};

declare global {
  interface Window {
    showMeter(ratio: number): void;
    roleThemeObservation: {
      flat: boolean;
      front: string;
      back: string;
      backTransform: string;
    } | null;
    permissionFixture: { allowed: boolean; running: boolean; settings: number };
    accessSettingsFixture: { go(path: string): Promise<void> };
    relationshipFixture: {
      requests: { roleId: number; backendPath: string }[];
      unexpected: string[];
      finish(id: number, ok: boolean, stage?: string | null): void;
      scope(kind: "role" | "backend" | "account"): void;
    };
    profileSessionFixture: {
      change(owner: string, session: string): void;
      reads: string[];
    };
    chatStickerFixture: {
      requests: { backendPath: string }[];
      sent: number;
      finish(id: number, ok: boolean, label?: string | null): void;
    };
    sceneCutFixture: {
      requested: string[];
      router: Pick<ReturnType<typeof import("react-router").createMemoryRouter>, "navigate">;
      state(value: string): void;
      hidden(value: boolean): void;
      scope(value: string): void;
      dirty(value: boolean): void;
    };
    cut(path: string): void;
    releaseCode(): void;
    shutterDurations: number[];
    __gameCoreSseStates: { connected: boolean; reconnecting: boolean }[];
    chatMutationCount: number;
    cropExports: (() => void)[];
    entryRevision: string;
    executedUnlistedScript?: boolean;
    graphEntryFrames: { camera?: string | null; positions: string }[];
    startGraphEntrySampling(): void;
    guideFrames: { t: number; width: number; padding: number }[];
    guideMoveFrames: number[][];
    scheduleTextStyles: [Element, string | null][];
  }
}
