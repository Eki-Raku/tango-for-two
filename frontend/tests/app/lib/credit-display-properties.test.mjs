import assert from "node:assert/strict";
import test from "node:test";
import { creditNumber, isZeroCredit } from "../../../app/lib/usage-format.ts";

test("displayed credits truncate toward zero for signed coefficients and decimal exponents", () => {
  for (const coefficient of [-999999999999999999n, -101n, -1n, 0n, 1n, 101n, 999999999999999999n]) {
    for (let exponent = -16; exponent <= 16; exponent++) {
      const input = `${coefficient}e${exponent}`;
      const shift = exponent + 2;
      const cents = shift >= 0
        ? coefficient * 10n ** BigInt(shift)
        : coefficient / 10n ** BigInt(-shift);
      const absolute = cents < 0n ? -cents : cents;
      const whole = (absolute / 100n).toLocaleString();
      const digits = String(absolute % 100n).padStart(2, "0").replace(/0+$/, "");
      const expected = `${cents < 0n ? "-" : ""}${whole}${digits ? "." + digits : ""}`;
      assert.equal(creditNumber(input), expected, input);
      assert.equal(isZeroCredit(input), coefficient === 0n, input);
    }
  }
});
