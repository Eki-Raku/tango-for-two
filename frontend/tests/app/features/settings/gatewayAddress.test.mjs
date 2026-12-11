import assert from "node:assert/strict";
import test from "node:test";
import { gatewayAddress } from "../../../../app/features/settings/gatewayAddress.ts";

test("request previews preserve explicit API prefixes and default only bare origins", () => {
  assert.equal(gatewayAddress("relay.example"), "https://relay.example/v1");
  assert.equal(gatewayAddress("relay.example:8443/api"), "https://relay.example:8443/api");
  assert.equal(gatewayAddress("https://relay.example/"), "https://relay.example/v1");
  assert.equal(gatewayAddress(" https://relay.example/api/openai/ "), "https://relay.example/api/openai");
  assert.equal(gatewayAddress("https://relay.example/v1"), "https://relay.example/v1");
});
test("call endpoints and credentials are not accepted as base addresses", () => {
  for (const value of ["https://relay.example/v1/models", "https://relay.example/v1/chat/completions", "https://relay.example/v1/completions", "https://relay.example/v1/responses", "http://relay.example", "https://key@relay.example", "https://relay.example?key=secret", "https://relay.example/#fragment"]) assert.equal(gatewayAddress(value), null);
});
