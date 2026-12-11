import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";

import {
  resolveBackendPath,
  normalizeBackendPath,
} from "../../../app/lib/runtime-config-core.ts";

test("normalizes explicit HTTP(S) backend paths", () => {
  assert.equal(normalizeBackendPath(" http://127.0.0.1:9876/// "), "http://127.0.0.1:9876");
  assert.equal(normalizeBackendPath(" api.game.example/ "), "http://api.game.example");
  assert.equal(normalizeBackendPath("file:///tmp/game"), "");
});

test("backend normalization rejects URL userinfo and removes query or fragment from the API base", () => {
  assert.equal(normalizeBackendPath("https://user:pass@api.game.example/service"), "");
  assert.equal(
    normalizeBackendPath("https://api.game.example/service?tenant=a#debug"),
    "https://api.game.example/service",
  );
});

test("rejects temporary tunnel endpoints at runtime", () => {
  assert.equal(
    normalizeBackendPath("https://temporary-preview.trycloudflare.com"),
    "",
  );
});

test("accepts an explicit remote HTTP(S) endpoint", () => {
  assert.equal(resolveBackendPath({
    isDesktop: true,
    storedBackendPath: "http://192.168.1.3:9876",
    runtimeConfigBackendPath: "https://api.game.example",
    location: { protocol: "tauri:", hostname: "localhost" },
  }), "https://api.game.example");
  assert.equal(resolveBackendPath({
    isDesktop: true,
    runtimeConfigBackendPath: "http://api.game.example:9876",
    location: { protocol: "tauri:", hostname: "localhost" },
  }), "http://api.game.example:9876");
});

test("rejects a loopback production endpoint and never falls back to a fixed IP", () => {
  assert.equal(resolveBackendPath({
    isDesktop: false,
    storedBackendPath: "http://192.168.1.3:9876",
    runtimeConfigBackendPath: "http://127.0.0.1:9876",
    location: { protocol: "https:", hostname: "app.game.example" },
  }), "");
  assert.equal(resolveBackendPath({
    isDesktop: true,
    runtimeConfigBackendPath: "",
    location: { protocol: "tauri:", hostname: "localhost" },
  }), "");
});

test("allows an explicit loopback endpoint only for a packaged debug desktop build", () => {
  const runtimeConfigBackendPath = "http://127.0.0.1:9876";
  const location = { protocol: "tauri:", hostname: "localhost" };

  assert.equal(resolveBackendPath({
    isDesktop: true,
    allowDesktopLoopback: true,
    runtimeConfigBackendPath,
    location,
  }), runtimeConfigBackendPath);
  assert.equal(resolveBackendPath({
    isDesktop: true,
    allowDesktopLoopback: false,
    runtimeConfigBackendPath,
    location,
  }), "");
  assert.equal(resolveBackendPath({
    isDesktop: false,
    allowDesktopLoopback: true,
    runtimeConfigBackendPath,
    location: { protocol: "https:", hostname: "app.game.example" },
  }), "");
});

test("local web ignores persisted loopback overrides and never derives a local backend", () => {
  assert.equal(resolveBackendPath({
    isDesktop: false,
    storedBackendPath: "http://127.0.0.1:9988",
    runtimeConfigBackendPath: "",
    location: { protocol: "http:", hostname: "localhost" },
  }), "");
  assert.equal(resolveBackendPath({
    isDesktop: false,
    storedBackendPath: "",
    runtimeConfigBackendPath: "",
    location: { protocol: "http:", hostname: "127.0.0.1" },
  }), "");
});

test("local web uses only an explicit runtime backend address", () => {
  assert.equal(resolveBackendPath({
    isDesktop: false,
    storedBackendPath: "http://127.0.0.1:9988",
    runtimeConfigBackendPath: "https://api.game.example",
    location: { protocol: "http:", hostname: "localhost" },
  }), "https://api.game.example");
});

test("repository does not ship a mutable source runtime config", () => {
  assert.equal(existsSync(new URL("../../public/t2-config.json", import.meta.url)), false);
});
