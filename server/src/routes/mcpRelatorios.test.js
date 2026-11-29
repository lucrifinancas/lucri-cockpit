import test from "node:test";
import assert from "node:assert/strict";
import { config, validTokenClaims, allowedClients, monthKeys, validateArgs, handleMcp } from "./mcpRelatorios.js";

const env = { MCP_ENABLED: "true", MCP_RESOURCE_URL: "https://example.com/mcp",
  MCP_OAUTH_ISSUER: "https://auth.example.com", MCP_INTROSPECTION_URL: "https://auth.example.com/introspect",
  MCP_INTROSPECTION_CLIENT_ID: "test", MCP_INTROSPECTION_CLIENT_SECRET: "fake-test-secret",
  MCP_GRANTS_JSON: JSON.stringify([{ sub: "test-sub", usuario_id: 1, sessao_versao: 1, clientes: [2, 3] }]) };
const request = (method, params = {}) => new Request(env.MCP_RESOURCE_URL, {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
});

test("opt-in and fail closed", async () => {
  assert.equal(config({}), null);
  assert.equal(config({ ...env, MCP_GRANTS_JSON: "[]" }), null);
  assert.equal((await handleMcp(request("tools/list"), {})).status, 404);
});
test("token must have issuer, audience, scope, expiration and active status", () => {
  const cfg = config(env);
  const claims = { active: true, iss: cfg.issuer, aud: cfg.resource, sub: "test-sub", exp: 200, scope: "relatorios:read" };
  assert.equal(validTokenClaims(claims, cfg, 100), true);
  for (const bad of [{ active: false }, { iss: "wrong" }, { aud: "wrong" }, { scope: "other" }, { exp: 99 }]) {
    assert.equal(validTokenClaims({ ...claims, ...bad }, cfg, 100), false);
  }
});
test("access follows explicit grant, role, active account and session version", () => {
  const grant = config(env).grants[0];
  const u = { id: 1, ativo: 1, sessao_versao: 1, papel: "analista" };
  assert.deepEqual(allowedClients(grant, u), [2, 3]);
  assert.deepEqual(allowedClients(grant, { ...u, papel: "cliente", cliente_id: 2 }), [2]);
  assert.deepEqual(allowedClients(grant, { ...u, ativo: 0 }), []);
  assert.deepEqual(allowedClients(grant, { ...u, sessao_versao: 2 }), []);
});
test("missing credentials challenge", async () => {
  const res = await handleMcp(request("tools/list"), env);
  assert.equal(res.status, 401);
  assert.match(res.headers.get("WWW-Authenticate"), /resource_metadata/);
});
test("unauthorized tenant never reaches executor", async () => {
  let called = false;
  const res = await handleMcp(request("tools/call", { name: "consultar_resumo_mensal", arguments: { cliente_id: 999, mes: "2026-10" } }), env,
    { authenticate: async () => ({ clientes: [2] }), execute: async () => { called = true; } });
  assert.equal((await res.json()).result.isError, true);
  assert.equal(called, false);
});
test("authorized tools list and call", async () => {
  const deps = { authenticate: async () => ({ clientes: [2] }), execute: async (_name, a) => ({ cliente_id: a.cliente_id }) };
  const list = await handleMcp(request("tools/list"), env, deps);
  assert.equal((await list.json()).result.tools.length, 4);
  const res = await handleMcp(request("tools/call", { name: "consultar_resumo_mensal", arguments: { cliente_id: 2, mes: "2026-10" } }), env, deps);
  assert.deepEqual((await res.json()).result.structuredContent, { cliente_id: 2 });
});
test("strict period and ID validation", () => {
  assert.equal(validateArgs("consultar_resumo_mensal", { cliente_id: 2, mes: "2026-13" }), false);
  assert.equal(validateArgs("consultar_resumo_mensal", { cliente_id: "2", mes: "2026-10" }), false);
  assert.equal(validateArgs("consultar_resumo_mensal", { cliente_id: 2, mes: "2026-10", extra: true }), false);
  assert.deepEqual(monthKeys("2026-01", 3), ["2025-11", "2025-12", "2026-01"]);
});
