import { ContaAzulOperacaoError } from './errors.js';
import { diagnosticoHttp, diagnosticoSeguro, diagnosticoLocal } from '../utils/diagnostico.js';

// Tudo que fala com a API do Conta Azul fica isolado aqui — se um dia
// trocarmos de ERP ou o Conta Azul mudar o contrato deles, é só mexer neste
// arquivo, sem afetar o resto do backend.

/** Endereços oficiais após a migração OAuth publicada em 14/08/2026. */
const AUTH_URL = "https://login.contaazul.com/#/oauth/authorize";
const TOKEN_URL = "https://api-v2.contaazul.com/oauth/token";
const SCOPE = "openid profile aws.cognito.signin.user.admin";

/** Query dentro do fragmento: a rota OAuth do login é processada pela aplicação do provedor. */
export function gerarUrlAutorizacao(env, state) {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: env.CONTA_AZUL_CLIENT_ID,
    redirect_uri: env.CONTA_AZUL_REDIRECT_URI,
    scope: SCOPE,
    state,
  });
  return `${AUTH_URL}?${params.toString()}`;
}

/** Usa o endpoint oficial de tokens e preserva apenas status/código permitido em falhas. */
async function solicitarToken(env, body, etapa) {
  const inicio = Date.now();
  const medidas = () => ({ tentativas: 1, duracao_ms: Math.max(0, Date.now() - inicio), recurso: 'oauth_token' });
  if (![env.CONTA_AZUL_CLIENT_ID, env.CONTA_AZUL_CLIENT_SECRET].every(v => typeof v === 'string' && v.length)) throw new ContaAzulOperacaoError(diagnosticoLocal(etapa, 'CONFIGURACAO_INTEGRACAO', medidas()));
  let basic;
  try { basic = btoa(`${env.CONTA_AZUL_CLIENT_ID}:${env.CONTA_AZUL_CLIENT_SECRET}`); }
  catch { throw new ContaAzulOperacaoError(diagnosticoLocal(etapa, 'CONFIGURACAO_INTEGRACAO', medidas())); }
  let resp;
  try {
    resp = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${basic}` },
      body: new URLSearchParams({ ...body, client_id: env.CONTA_AZUL_CLIENT_ID, client_secret: env.CONTA_AZUL_CLIENT_SECRET }),
    });
  } catch (error) {
    throw new ContaAzulOperacaoError(diagnosticoSeguro({ ...medidas(), versao: 1, origem: 'comunicacao', etapa, tipo: ['AbortError', 'TimeoutError'].includes(error?.name) ? 'TEMPO_ESGOTADO' : 'REDE' }));
  }
  if (!resp.ok) {
    const data = await resp.json().catch(() => null);
    throw new ContaAzulOperacaoError(diagnosticoHttp(resp.status, etapa, medidas(), data?.error));
  }
  const data = await resp.json().catch(() => null);
  const expiresIn = Number(data?.expires_in);
  if (!data || typeof data.access_token !== 'string' || !data.access_token || !Number.isFinite(expiresIn) || expiresIn <= 0 || !Number.isFinite(new Date(Date.now() + expiresIn * 1000).getTime()) || (data.refresh_token != null && (typeof data.refresh_token !== 'string' || !data.refresh_token))) {
    throw new ContaAzulOperacaoError(diagnosticoSeguro({ ...medidas(), versao: 1, origem: 'resposta_conta_azul', etapa, tipo: 'RESPOSTA_INVALIDA', status_origem: resp.status }));
  }
  return { ...data, expires_in: expiresIn };
}

/** Code por tokens no endpoint atual, mantendo scopes, credenciais e callback cadastrados. */
export async function trocarCodePorToken(env, code) {
  const dados = await solicitarToken(env, { grant_type: 'authorization_code', code, redirect_uri: env.CONTA_AZUL_REDIRECT_URI }, 'autorizacao');
  if (!dados.refresh_token) throw new ContaAzulOperacaoError(diagnosticoSeguro({ versao: 1, origem: 'resposta_conta_azul', etapa: 'autorizacao', tipo: 'RESPOSTA_INVALIDA', status_origem: 200 }));
  return { accessToken: dados.access_token, refreshToken: dados.refresh_token, expiraEm: new Date(Date.now() + dados.expires_in * 1000).toISOString() };
}

/** Renova como antes; falha preserva evidência sem guardar refresh token no erro. */
export async function renovarToken(env, refreshToken) {
  const dados = await solicitarToken(env, { grant_type: 'refresh_token', refresh_token: refreshToken }, 'renovacao_token');
  return { accessToken: dados.access_token, refreshToken: dados.refresh_token ?? refreshToken, expiraEm: new Date(Date.now() + dados.expires_in * 1000).toISOString() };
}
