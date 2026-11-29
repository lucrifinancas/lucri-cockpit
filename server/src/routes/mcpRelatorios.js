// Integração MCP privada, somente leitura, para relatórios.
// Desabilitada até que um servidor OAuth compatível e os vínculos sejam configurados.
import { buscarClientePorId } from "../db/clientes.js";
import { buscarUsuarioPorId } from "../db/usuarios.js";
import { obterAccessTokenValido } from "../contaazul/tokenManager.js";
import { computarMes } from "../contaazul/historico.js";
import { buscarContasAPagar, buscarContasAReceber, buscarCategorias } from "../contaazul/api.js";
import { normalizarLancamento } from "../contaazul/normalizar.js";
import { listarOverridesDespesa, listarMaesPorCategoria } from "../db/categoriaDespesa.js";
import { listarMaesPorCategoriaReceita } from "../db/categoriaReceita.js";
import { classificarDespesas, idsDeDespesa } from "../utils/despesas.js";

const SCOPE = "relatorios:read";
const VERSIONS = ["2025-03-26", "2025-06-18", "2025-11-25"];
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const POS_ID = { type: "integer", minimum: 1 };
const MES = { type: "string", pattern: "^\\d{4}-(0[1-9]|1[0-2])$" };
const schema = (properties, required = Object.keys(properties)) => ({
  type: "object", properties, required, additionalProperties: false,
});
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const securitySchemes = [{ type: "oauth2", scopes: [SCOPE] }];
export const tools = [
  { name: "listar_clientes_autorizados", description: "Lista somente empresas autorizadas para este usuário e conector.", inputSchema: schema({}), annotations: readOnly },
  { name: "consultar_resumo_mensal", description: "Consulta valores pagos de títulos com vencimento no mês, despesas classificadas e abertos. Não representa caixa por data de liquidação.", inputSchema: schema({ cliente_id: POS_ID, mes: MES }), annotations: readOnly },
  { name: "consultar_historico_mensal", description: "Histórico calculado pelo Cockpit até o mês final escolhido, com data da atualização; meses ausentes são nulos.", inputSchema: schema({ cliente_id: POS_ID, mes_final: MES, meses: { type: "integer", minimum: 1, maximum: 24 } }), annotations: readOnly },
  { name: "consultar_categorias_mensais", description: "Recebimentos e despesas classificadas por mãe e categoria original; agregados sem nomes de contrapartes. Filtro por vencimento.", inputSchema: schema({ cliente_id: POS_ID, mes: MES }), annotations: readOnly },
].map(tool => ({ ...tool, securitySchemes, _meta: { securitySchemes } }));
const notes = [
  "Filtro por vencimento, não pela data efetiva de liquidação ou competência.",
  "Valores pagos e em aberto refletem a consulta/recálculo, não uma fotografia imutável do fechamento.",
  "Somente a primeira categoria de cada título é usada; resultado gerencial = receitas menos despesas classificadas.",
  "Não utilizar como saldo bancário histórico, faturamento de vendas ou DRE contábil.",
];
const json = (body, status = 200, headers = {}) => Response.json(body, {
  status, headers: { "Cache-Control": "no-store", ...headers },
});
const validId = (id) => Number.isSafeInteger(id) && id > 0;
const validMonth = (m) => typeof m === "string" && MONTH.test(m) && Number(m.slice(0, 4)) >= 2000 && Number(m.slice(0, 4)) <= 2099;
const httpsUrl = (value) => {
  try { const u = new URL(value); return u.protocol === "https:" && !u.username && !u.password && !u.hash; }
  catch { return false; }
};
export function config(env) {
  if (env.MCP_ENABLED !== "true") return null;
  const { MCP_RESOURCE_URL: resource, MCP_OAUTH_ISSUER: issuer, MCP_INTROSPECTION_URL: introspection,
    MCP_INTROSPECTION_CLIENT_ID: clientId, MCP_INTROSPECTION_CLIENT_SECRET: secret, MCP_GRANTS_JSON: raw } = env;
  if (![resource, issuer, introspection].every(httpsUrl) || !clientId || !secret || !raw) return null;
  if (new URL(resource).pathname !== "/mcp" || new URL(resource).search) return null;
  let grants;
  try { grants = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(grants) || !grants.length || grants.length > 200) return null;
  if (!grants.every(g => g && typeof g.sub === "string" && g.sub && validId(g.usuario_id) &&
      validId(g.sessao_versao) && Array.isArray(g.clientes) && g.clientes.length && g.clientes.length <= 100 && g.clientes.every(validId))) return null;
  if (new Set(grants.map(g => g.sub)).size !== grants.length) return null;
  return { resource, issuer, introspection, clientId, secret, grants };
}
export function resourceMetadata(cfg) {
  return { resource: cfg.resource, authorization_servers: [cfg.issuer], scopes_supported: [SCOPE], bearer_methods_supported: ["header"] };
}
export function validTokenClaims(t, cfg, now = Date.now() / 1000) {
  return t?.active === true && t.iss === cfg.issuer && typeof t.sub === "string" &&
    (Array.isArray(t.aud) ? t.aud.includes(cfg.resource) : t.aud === cfg.resource) &&
    typeof t.exp === "number" && Number.isFinite(t.exp) && t.exp > now &&
    typeof t.scope === "string" && t.scope.split(/\s+/).includes(SCOPE);
}
export function allowedClients(grant, user) {
  if (!grant || !user || user.ativo !== 1 || user.id !== grant.usuario_id || user.sessao_versao !== grant.sessao_versao) return [];
  if (user.papel === "cliente") return grant.clientes.filter(id => id === user.cliente_id);
  if (!["master", "analista"].includes(user.papel)) return [];
  return [...new Set(grant.clientes)];
}
async function authenticate(req, env, cfg) {
  const m = /^Bearer ([^\s]+)$/i.exec(req.headers.get("Authorization") || "");
  if (!m || m[1].length > 8192) return null;
  // Não repassar cookies, tokens do Conta Azul ou credenciais do Cockpit.
  const res = await fetch(cfg.introspection, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
    headers: { "Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json" },
    body: new URLSearchParams({ token: m[1], token_type_hint: "access_token", client_id: cfg.clientId, client_secret: cfg.secret }),
  });
  if (res.status >= 500 || res.status === 429) throw new Error("oauth_indisponivel");
  if (!res.ok) return null;
  const claims = await res.json();
  if (!validTokenClaims(claims, cfg)) return null;
  const grant = cfg.grants.find(g => g.sub === claims.sub);
  if (!grant) return null;
  const user = await buscarUsuarioPorId(env.DB, grant.usuario_id);
  const clientes = allowedClients(grant, user);
  return clientes.length ? { clientes } : null;
}
function monthRange(m) {
  const [y, n] = m.split("-").map(Number);
  return { de: m + "-01", ate: m + "-" + String(new Date(Date.UTC(y, n, 0)).getUTCDate()).padStart(2, "0") };
}
export function monthKeys(final, count) {
  const [y, n] = final.split("-").map(Number);
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(y, n - count + i, 1));
    return d.toISOString().slice(0, 7);
  });
}
export function validateArgs(name, a) {
  if (!a || typeof a !== "object" || Array.isArray(a)) return false;
  const tool = tools.find(t => t.name === name);
  if (!tool || Object.keys(a).some(k => !Object.hasOwn(tool.inputSchema.properties, k))) return false;
  if (name === "listar_clientes_autorizados") return Object.keys(a).length === 0;
  if (!validId(a.cliente_id)) return false;
  return name === "consultar_historico_mensal"
    ? validMonth(a.mes_final) && Number.isInteger(a.meses) && a.meses >= 1 && a.meses <= 24
    : validMonth(a.mes);
}
function aggregate(rows, subcategory) {
  const groups = new Map();
  for (const r of rows) {
    const mae = r.mae ?? "Sem mãe", categoria = r[subcategory] ?? "Sem categoria";
    const key = JSON.stringify([mae, categoria]);
    const val = r.valor_pago;
    if (typeof val !== "number" || !Number.isFinite(val)) throw new Error("valor_invalido");
    const entry = groups.get(key) ?? { mae, categoria, valor_pago: 0 };
    entry.valor_pago += val;
    groups.set(key, entry);
  }
  return [...groups.values()].sort((a, b) => b.valor_pago - a.valor_pago);
}
async function execute(name, a, env, identity) {
  if (name === "listar_clientes_autorizados") {
    const placeholders = identity.clientes.map(() => "?").join(",");
    const { results } = await env.DB.prepare("SELECT id, nome FROM clientes WHERE id IN (" + placeholders + ") ORDER BY nome").bind(...identity.clientes).all();
    return { clientes: results.filter(Boolean).map(({ id, nome }) => ({ id, nome })) };
  }
  if (!identity.clientes.includes(a.cliente_id)) throw new Error("sem_acesso");
  const cliente = await buscarClientePorId(env.DB, a.cliente_id);
  if (!cliente) throw new Error("sem_acesso");
  const base = { cliente: { id: cliente.id, nome: cliente.nome }, origem: "Lucri Cockpit", consultado_em: new Date().toISOString(), ressalvas: notes };
  if (name === "consultar_historico_mensal") {
    const keys = monthKeys(a.mes_final, a.meses);
    const { results } = await env.DB.prepare("SELECT mes, receitas, despesas, vencidas, atualizado_em FROM historico_mensal WHERE cliente_id = ? AND mes IN (" + keys.map(() => "?").join(",") + ")").bind(cliente.id, ...keys).all();
    const byMonth = new Map(results.map(r => [r.mes, r]));
    return { ...base, meses: keys.map(m => {
      const r = byMonth.get(m);
      return r ? { ...r, disponivel: true, resultado: r.receitas - r.despesas }
        : { mes: m, disponivel: false, receitas: null, despesas: null, resultado: null, vencidas: null, atualizado_em: null };
    }) };
  }
  const token = await obterAccessTokenValido(env.DB, env, cliente.id);
  if (!token) throw new Error("conta_azul_indisponivel");
  const periodo = monthRange(a.mes);
  if (name === "consultar_resumo_mensal") {
    const r = await computarMes(env.DB, token, cliente.id, a.mes);
    return { ...base, periodo, base_temporal: "vencimento", receitas_pagas: r.receitas, despesas_classificadas_pagas: r.despesas,
      resultado_gerencial: r.receitas - r.despesas, recebiveis_vencidos_na_consulta: r.vencidas,
      receber_aberto: r.receberAberto, pagar_aberto: r.pagarAberto };
  }
  const [pagar, receber, cats, overrides, maesD, maesR] = await Promise.all([
    buscarContasAPagar(token, periodo), buscarContasAReceber(token, periodo), buscarCategorias(token),
    listarOverridesDespesa(env.DB, cliente.id), listarMaesPorCategoria(env.DB, cliente.id), listarMaesPorCategoriaReceita(env.DB, cliente.id),
  ]);
  const receitas = receber.itens.map(i => {
    const r = normalizarLancamento(i, "entrada");
    return { ...r, mae: maesR.get(r.categoria_id)?.mae_nome ?? null };
  });
  const despesas = classificarDespesas(pagar.itens.map(i => normalizarLancamento(i, "saida")), idsDeDespesa(cats.itens, overrides), maesD);
  return { ...base, periodo, base_temporal: "vencimento", receitas_por_categoria: aggregate(receitas, "categoria"), despesas_por_categoria: aggregate(despesas, "subcategoria") };
}
const rpc = (id, result) => json({ jsonrpc: "2.0", id, result });
const err = (id, code, message) => json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
export async function handleMcp(req, env, dependencies = {}) {
  const cfg = config(env);
  if (!cfg) return json({ erro: "Integração indisponível." }, 404);
  const origin = req.headers.get("Origin");
  if (origin && origin !== "https://chatgpt.com") return json({ erro: "Origem não permitida." }, 403);
  if (req.method !== "POST") return json({ erro: "Método não suportado." }, 405, { Allow: "POST" });
  if (!(req.headers.get("Content-Type") || "").toLowerCase().startsWith("application/json")) return json({ erro: "Formato inválido." }, 415);
  const version = req.headers.get("MCP-Protocol-Version");
  if (version && !VERSIONS.includes(version)) return json({ erro: "Versão MCP não suportada." }, 400);
  let identity;
  try { identity = await (dependencies.authenticate ?? authenticate)(req, env, cfg); }
  catch { return json({ erro: "Autenticação indisponível." }, 503); }
  if (!identity) {
    const metadata = new URL("/.well-known/oauth-protected-resource/mcp", cfg.resource).href;
    return json({ erro: "Não autenticado ou sem acesso." }, 401, {
      "WWW-Authenticate": 'Bearer resource_metadata="' + metadata + '", scope="' + SCOPE + '"',
    });
  }
  let msg;
  try {
    if (Number(req.headers.get("Content-Length")) > 65536) return json({ erro: "Corpo excessivo." }, 413);
    const reader = req.body?.getReader();
    if (!reader) return err(null, -32700, "Parse error");
    const chunks = []; let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 65536) { await reader.cancel(); return json({ erro: "Corpo excessivo." }, 413); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    msg = JSON.parse(new TextDecoder().decode(bytes));
  } catch { return err(null, -32700, "Parse error"); }
  if (!msg || Array.isArray(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string" ||
      (Object.hasOwn(msg, "id") && !["string", "number"].includes(typeof msg.id))) return err(null, -32600, "Invalid Request");
  if (!Object.hasOwn(msg, "id")) return new Response(null, { status: 202, headers: { "Cache-Control": "no-store" } });
  const { id, method, params } = msg;
  if (method === "initialize") return rpc(id, { protocolVersion: VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : VERSIONS.at(-1),
    capabilities: { tools: {} }, serverInfo: { name: "lucri-cockpit-relatorios", version: "0.1.0" },
    instructions: "Dados financeiros confidenciais. Confira cliente, período, base de vencimento e ressalvas. Nunca trate mês indisponível como zero." });
  if (method === "ping") return rpc(id, {});
  if (method === "tools/list") return rpc(id, { tools });
  if (method !== "tools/call") return err(id, -32601, "Method not found");
  const { name, arguments: args = {} } = params ?? {};
  if (!validateArgs(name, args)) return err(id, -32602, "Invalid params");
  // Bloqueia antes de qualquer leitura de empresa, inclusive se execute for alterado.
  if (name !== "listar_clientes_autorizados" && !identity.clientes.includes(args.cliente_id)) {
    return rpc(id, { isError: true, content: [{ type: "text", text: "Empresa não autorizada." }] });
  }
  try {
    const data = await (dependencies.execute ?? execute)(name, args, env, identity);
    return rpc(id, { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data });
  } catch {
    return rpc(id, { isError: true, content: [{ type: "text", text: "Dados indisponíveis. Não substitua por zero; verifique o Cockpit." }] });
  }
}
