import assert from "node:assert/strict";
import test from "node:test";


test("Core Journey keeps one Shanghai reference date across a midnight-spanning run", async () => {
  const previous = process.env.T2_CORE_REFERENCE_DATE;
  const previousBackend = process.env.T2_CORE_BACKEND_URL;
  process.env.T2_CORE_REFERENCE_DATE = "2026-02-28";
  process.env.T2_CORE_BACKEND_URL = "http://127.0.0.1:9876";
  try {
    const { localDate } = await import(
      "../../../e2e/core-journey-fixture.mjs?reference-date-contract"
    );
    assert.equal(localDate(), "2026-02-28");
    assert.equal(localDate(1), "2026-03-01");
  } finally {
    if (previous === undefined) delete process.env.T2_CORE_REFERENCE_DATE;
    else process.env.T2_CORE_REFERENCE_DATE = previous;
    if (previousBackend === undefined) delete process.env.T2_CORE_BACKEND_URL;
    else process.env.T2_CORE_BACKEND_URL = previousBackend;
  }
});
