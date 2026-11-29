import { buscarUsuarioPorId } from '../db/usuarios.js';

/** O único escopo concedido dá acesso a consultas, nunca a operações financeiras de escrita. */
export const SCOPE = 'relatorios:read';

/** Valida configuração opt-in e vínculos explícitos; nenhum usuário recebe todas as empresas por padrão. */
export function config(env) {
  if (env.MCP_ENABLED !== 'true' || !env.OAUTH_KV || !env.DB) return null;
  try {
    const resource = new URL(env.MCP_RESOURCE_URL);
    if (resource.protocol !== 'https:' || resource.username || resource.password || resource.hash || resource.search || resource.pathname !== '/mcp') return null;
    const grants = JSON.parse(env.MCP_GRANTS_JSON);
    if (!Array.isArray(grants) || !grants.length || grants.length > 200) return null;
    const validId = id => Number.isSafeInteger(id) && id > 0;
    if (grants.some(g => !validId(g?.usuario_id) || !validId(g.sessao_versao) || !Array.isArray(g.clientes) || !g.clientes.length || g.clientes.length > 100 || g.clientes.some(id => !validId(id)))) return null;
    if (new Set(grants.map(g => g.usuario_id)).size !== grants.length) return null;
    const redirects = env.MCP_REDIRECT_URIS_JSON ? JSON.parse(env.MCP_REDIRECT_URIS_JSON) : ['https://chatgpt.com/connector_platform_oauth_redirect'];
    if (!Array.isArray(redirects) || !redirects.length || redirects.length > 10 || redirects.some(raw => {
      const u = new URL(raw); return u.origin !== 'https://chatgpt.com' || u.username || u.password || u.hash || u.search || !(u.pathname === '/connector_platform_oauth_redirect' || /^\/connector\/oauth\/[a-zA-Z0-9_-]+$/.test(u.pathname));
    })) return null;
    return { resource: resource.href, issuer: resource.origin, grants, redirects, dre: env.MCP_DRE_ENABLED === 'true' };
  } catch { return null; }
}

/** Aplica conta ativa, papel atual e versão de sessão; cliente final só vê sua própria empresa. */
export function allowedClients(grant, user) {
  if (!grant || !user || user.ativo !== 1 || user.id !== grant.usuario_id || user.sessao_versao !== grant.sessao_versao) return [];
  if (user.papel === 'cliente') return grant.clientes.filter(id => id === user.cliente_id);
  return ['master', 'analista'].includes(user.papel) ? [...new Set(grant.clientes)] : [];
}

/** Revalida a autorização em toda consulta/renovação; remoção de empresa e troca de senha revogam o acesso. */
export async function resolveIdentity(env, props) {
  const cfg = config(env);
  if (!cfg || !props || !Number.isSafeInteger(props.usuario_id) || !Array.isArray(props.clientes)) return null;
  const grant = cfg.grants.find(g => g.usuario_id === props.usuario_id);
  const user = await buscarUsuarioPorId(env.DB, props.usuario_id);
  if (!user || props.sessao_versao !== user.sessao_versao) return null;
  const clients = allowedClients(grant, user).filter(id => props.clientes.includes(id));
  return clients.length ? { clientes: clients, usuarioId: user.id, papel: user.papel, versao: user.sessao_versao } : null;
}
