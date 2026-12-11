import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { relationshipApi } from "../../../app/lib/api.ts";

class MemoryStorage {
  #values = new Map();

  getItem(key) {
    return this.#values.get(key) ?? null;
  }

  setItem(key, value) {
    this.#values.set(key, String(value));
  }

  removeItem(key) {
    this.#values.delete(key);
  }
}

function installBrowserGlobals() {
  globalThis.window = new EventTarget();
  globalThis.window.location = { protocol: "http:", hostname: "localhost" };
  globalThis.document = {
    cookie: "",
    documentElement: {
      classList: { contains: () => false },
      dataset: {},
      style: {},
    },
  };
  globalThis.localStorage = new MemoryStorage();
}

function relationshipPolicyResponse(roleId) {
  return {
    role_id: roleId,
    relationship_policy: {
      stage: "stranger",
      relationship_track: {
        type: "mentor",
        source: "bond",
        locked: false,
        warnings: [],
      },
      allow_intimate_relationship: true,
      source: "bond",
      expression_boundary: {},
      memory_depth: {},
      proactive_boundary: {},
      event_plan_event_types: ["small_happening"],
      warnings: [],
    },
    relationship_summary: {
      text: "当前仍在互相熟悉。",
      source: "stage_fallback",
      is_fallback: true,
      warnings: ["missing_dynamic_relationship_summary_fallback"],
    },
    relationship_health: {
      status: "ok",
      blockers: [],
      warnings: [],
    },
  };
}

beforeEach(() => {
  installBrowserGlobals();
});

afterEach(() => {
  delete globalThis.fetch;
  delete globalThis.document;
  delete globalThis.window;
  delete globalThis.localStorage;
});

test("relationshipApi fetches policy through the shared request helper", async () => {
  const requests = [];
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url: String(url), init });
    if (String(url).endsWith("/t2-config.json")) {
      return new Response("", { status: 404 });
    }
    return new Response(JSON.stringify({
      code: 200,
      msg: "ok",
      data: relationshipPolicyResponse(42),
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  const result = await relationshipApi.fetchPolicy(42, "http://api.example");
  const apiRequest = requests.find((request) => request.url.includes("/api/relationship/policy"));

  assert.equal(result.role_id, 42);
  assert.equal(result.relationship_summary.source, "stage_fallback");
  assert.equal(apiRequest.url, "http://api.example/api/relationship/policy?role_id=42");
  assert.equal(apiRequest.init.method, "GET");
  assert.equal(apiRequest.init.body, undefined);
});

test("relationshipApi does not expose ordinary relationship_track updates", () => {
  assert.equal("updateTrack" in relationshipApi, false);
});

test("relationshipApi enables intimacy through PUT without exposing a disable payload", async () => {
  const requests = [];
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url: String(url), init });
    if (String(url).endsWith("/t2-config.json")) {
      return new Response("", { status: 404 });
    }
    return new Response(JSON.stringify({
      code: 200,
      msg: "ok",
      data: relationshipPolicyResponse(42),
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  const result = await relationshipApi.enableIntimacy(42, "http://api.example");
  const apiRequest = requests.find((request) => request.url.includes("/api/relationship/intimacy"));

  assert.equal(result.relationship_policy.allow_intimate_relationship, true);
  assert.equal(apiRequest.url, "http://api.example/api/relationship/intimacy");
  assert.equal(apiRequest.init.method, "PUT");
  assert.deepEqual(JSON.parse(apiRequest.init.body), {
    role_id: 42,
    allow_intimate_relationship: true,
  });
  assert.equal("updateIntimacyAllowed" in relationshipApi, false);
});

test("relationshipApi exposes revisioned cognition management operations", async () => {
  const requests = [];
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url: String(url), init });
    if (String(url).endsWith("/t2-config.json")) {
      return new Response("", { status: 404 });
    }
    return new Response(JSON.stringify({
      code: 200,
      msg: "ok",
      data: {
        role_id: 42,
        revision: 3,
        sections: {
          user_model: [],
          shared_history: [],
          relationship_model: [],
          role_adaptations: [],
        },
        private_hypotheses: [],
        audit: [],
      },
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  await relationshipApi.fetchCognition(42, "http://api.example");
  await relationshipApi.correctCognition(42, {
    section: "user_model",
    key: "preference.communication",
    summary: "我喜欢直接表达",
    expectedRevision: 3,
  }, "http://api.example");
  await relationshipApi.forgetCognition(42, {
    section: "user_model",
    key: "preference.communication",
    expectedRevision: 4,
  }, "http://api.example");
  await relationshipApi.confirmCognitionHypothesis(42, {
    key: "preference.quiet_support",
    targetSection: "user_model",
    summary: "我喜欢安静陪伴",
    expectedRevision: 5,
  }, "http://api.example");
  await relationshipApi.undoCognitionAction(42, "action-1", 6, "http://api.example");

  const apiRequests = requests.filter((request) => request.url.includes("/api/relationship/cognition"));
  assert.deepEqual(apiRequests.map((request) => request.init.method), ["GET", "POST", "POST", "POST", "POST"]);
  assert.equal(apiRequests[0].url, "http://api.example/api/relationship/cognition?role_id=42");
  assert.deepEqual(JSON.parse(apiRequests[1].init.body), {
    role_id: 42,
    section: "user_model",
    key: "preference.communication",
    summary: "我喜欢直接表达",
    expected_revision: 3,
  });
  assert.deepEqual(JSON.parse(apiRequests[2].init.body), {
    role_id: 42,
    section: "user_model",
    key: "preference.communication",
    expected_revision: 4,
  });
  assert.deepEqual(JSON.parse(apiRequests[3].init.body), {
    role_id: 42,
    key: "preference.quiet_support",
    target_section: "user_model",
    summary: "我喜欢安静陪伴",
    expected_revision: 5,
  });
  assert.equal(
    apiRequests[4].url,
    "http://api.example/api/relationship/cognition/audit/action-1/undo",
  );
  assert.deepEqual(JSON.parse(apiRequests[4].init.body), {
    role_id: 42,
    expected_revision: 6,
  });
});
