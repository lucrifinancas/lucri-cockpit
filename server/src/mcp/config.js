import { buscarUsuarioPorId } from '../db/usuarios.js';
import { legacyGrants } from './legacy.js';
import { mcpGrant } from '../db/mcpPermissoes.js';

/** O único escopo concedido dá acesso a consultas, nunca a operações financeiras de escrita. */
export const SCOPE = 'relatorios:read';

/** Valida transporte opt-in; a autorização efetiva é lida do D1 ou do legado em cada chamada. */
export function config(env) {
  if (env.MCP_ENABLED !== 'true' || !env.OAUTH_KV || !env.DB) return null;
  try {
    const resource = new URL(env.MCP_RESOURCE_URL);
    if (resource.protocol !== 'https:' || resource.username || resource.password || resource.hash || resource.search || resource.pathname !== '/mcp') return null;
    // A autoridade pode estar no D1; o secret legado não é obrigatório após a migração.
    const grants = legacyGrants(env) ?? [];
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
  if (props.clientes.length>1000 || props.clientes.some(id=>!Number.isSafeInteger(id)||id<=0)) return null;
  const grant = await mcpGrant(env,props.usuario_id);
  if (!grant || (props.revogacao_versao??0)!==grant.revogacao_versao) return null;
  const user = await buscarUsuarioPorId(env.DB, props.usuario_id);
  if (!user || props.sessao_versao !== user.sessao_versao) return null;
  const clients = allowedClients(grant, user).filter(id => props.clientes.includes(id));
  return clients.length ? { clientes: clients, usuarioId: user.id, papel: user.papel, versao: user.sessao_versao, revogacaoVersao: grant.revogacao_versao, oauthProps: {usuario_id:user.id,sessao_versao:user.sessao_versao,clientes:props.clientes,revogacao_versao:grant.revogacao_versao} } : null;
}
