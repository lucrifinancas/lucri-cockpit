import { Hono } from 'hono';
import { OAuthProvider, OAuthError, AuthorizationError } from '@cloudflare/workers-oauth-provider';
import { lerSessaoValida } from '../auth/sessao.js';
import { dentroDoLimite } from '../db/limiteTaxa.js';
import { config, allowedClients, resolveIdentity, SCOPE } from './config.js';
import { handleMcp } from '../routes/mcpRelatorios.js';
import { mcpGrant } from '../db/mcpPermissoes.js';

/** Escapa todas as variáveis da tela de consentimento, incluindo nomes auto-declarados pelo cliente OAuth. */
const escape = value => String(value ?? '').replace(/[&<>"']/g,c=>`&#${c.charCodeAt(0)};`);

/** HTML sem scripts/iframes; só o consentimento admite seu callback OAuth exato no redirecionamento do POST. */
function page(body, headers = new Headers(), status = 200, formRedirect = null) {
  headers.set('Content-Type','text/html; charset=utf-8');headers.set('Cache-Control','no-store');
  // Chrome aplica form-action também à cadeia de redirecionamento do POST. O destino
  // adicional só é passado após validar callback exato contra a configuração privada.
  const formAction = formRedirect ? "'self' " + new URL(formRedirect).href : "'self'";
  headers.set('Content-Security-Policy',`default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; frame-ancestors 'none'; base-uri 'none'`);
  // no-referrer transforma Origin do POST HTML em null. same-origin preserva o POST
  // interno protegido por CSRF e omite Referer (inclusive o pedido OAuth) ao sair do site.
  headers.set('Referrer-Policy','same-origin');headers.set('X-Content-Type-Options','nosniff');headers.set('X-Frame-Options','DENY');
  return new Response(`<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Autorizar Lucri Cockpit</title><style>body{font:16px system-ui;color:#010116;background:#f4f5f7;margin:0;padding:24px}main{max-width:640px;margin:40px auto;background:white;border:1px solid #e5e4e7;border-radius:16px;padding:24px;overflow-wrap:anywhere}label{display:block;padding:12px 0}button,a{font:inherit}button{padding:12px 18px;margin:8px 8px 0 0;border:1px solid #55566b;border-radius:8px;background:#fff;cursor:pointer}button[value=approve]{background:#00eb85}input{width:20px;height:20px;vertical-align:middle}a{color:#00758a}:focus-visible{outline:3px solid #00758a;outline-offset:3px}</style><main>${body}</main></html>`,{status,headers});
}

/** Consentimento humano separado das ferramentas MCP; nunca autentica usando tokens do ERP. */
function consentApp(cfg) {
  const app = new Hono();
  app.all('/oauth/authorize',async c=>{
    const req=c.req.raw;
    if (!['GET','POST'].includes(req.method)) return new Response(null,{status:405,headers:{Allow:'GET, POST'}});
    const user=await lerSessaoValida(c,c.env.JWT_SECRET,c.env.DB);
    if (!user || user.acesso_assistido) {
      if (req.method==='POST') return page('<h1>Sessão indisponível</h1><p>Entre novamente no Cockpit e reinicie a conexão.</p>',undefined,401);
      // Abrir em outra guia mantém o pedido OAuth na guia atual; Google e senha usam o login já existente.
      const login=new URL('/login',c.env.APP_URL).href;
      return page(`<h1>Conectar Lucri Cockpit</h1><p>Entre com sua conta do Cockpit. Depois volte a esta guia e continue.</p><p><a href="${escape(login)}" target="_blank" rel="noopener noreferrer">Entrar no Cockpit</a></p><a href="${escape(req.url)}">Já entrei, continuar</a>`,undefined,401);
    }
    const grant=await mcpGrant(c.env,user.sub);
    const identity=await resolveIdentity(c.env,{usuario_id:user.sub,sessao_versao:user.versao,revogacao_versao:grant?.revogacao_versao??0,clientes:allowedClients(grant,{...user,id:user.sub,ativo:1,sessao_versao:user.versao})});
    if (!identity) return page('<h1>Acesso não autorizado</h1><p>Sua conta não possui uma autorização MCP vigente. Peça à administração da Lucri.</p>',undefined,403);
    const oauth=c.env.OAUTH_PROVIDER;
    try {
      if (req.method==='GET') {
        const auth=await oauth.parseAuthRequest(req);
        if (auth.resource!==cfg.resource || auth.codeChallengeMethod!=='S256' || !auth.codeChallenge || auth.scope.some(s=>![SCOPE,'offline_access'].includes(s)) || !auth.scope.includes(SCOPE)) return page('<h1>Pedido não autorizado</h1><p>O pedido deve usar PKCE S256 e acesso somente de leitura para este servidor.</p>',undefined,400);
        if (!cfg.redirects.includes(auth.redirectUri)) return page('<h1>Destino não autorizado</h1>',undefined,400);
        const details=await oauth.describeConsent(auth);
        const {results}=await c.env.DB.prepare('SELECT id,nome FROM clientes WHERE id IN (SELECT value FROM json_each(?)) ORDER BY nome').bind(JSON.stringify(identity.clientes)).all();
        const consent=await oauth.beginConsent(auth);
        return page(`<h1>Autorizar leitura de relatórios</h1><p>Conta do Cockpit: <strong>${escape(user.email)}</strong>.</p><p>Aplicativo: <strong>${escape(details.clientName)}</strong>. O nome é informado pelo aplicativo; o destino autorizado é <strong>${escape(details.redirectHost)}</strong>.</p><p>Permissão: somente consultar dados financeiros das empresas selecionadas. Não permite alterar lançamentos, categorias ou conexões. Inclui renovação do acesso quando solicitada.</p><form method="post"><input type="hidden" name="handle" value="${escape(consent.handle)}"><input type="hidden" name="usuario" value="${user.sub}"><input type="hidden" name="versao" value="${user.versao}"><input type="hidden" name="revogacao" value="${identity.revogacaoVersao}"><fieldset><legend>Selecione as empresas autorizadas</legend>${results.map(row=>`<label><input type="checkbox" name="cliente" value="${row.id}"> ${escape(row.nome)}</label>`).join('')}</fieldset><p>Vencimento não é liquidação. Saldos históricos não são disponibilizados. Meses sem cálculo não equivalem a zero.</p><button name="decision" value="approve">Autorizar leitura</button><button name="decision" value="deny">Recusar</button></form>`,consent.headers,200,auth.redirectUri);
      }
      if (req.headers.get('Origin')!==cfg.issuer || !req.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded')) return page('<h1>Pedido inválido</h1>',undefined,403);
      const text=await req.text();if (new TextEncoder().encode(text).length>16384) return page('<h1>Pedido excessivo</h1>',undefined,413);
      const form=new URLSearchParams(text),handle=form.get('handle');
      if (form.get('usuario')!==String(user.sub) || form.get('versao')!==String(user.versao) || form.get('revogacao')!==String(identity.revogacaoVersao)) return page('<h1>A conta mudou</h1><p>Reinicie a autorização na conta desejada.</p>',undefined,403);
      if (form.get('decision')==='deny') {
        const denied=await oauth.denyConsent(req,handle);
        return new Response(null,{status:302,headers:denied.headers});
      }
      const clients=[...new Set(form.getAll('cliente').map(Number))];
      if (form.get('decision')!=='approve' || !clients.length || clients.some(id=>!identity.clientes.includes(id))) return page('<h1>Seleção inválida</h1><p>Volte e selecione somente empresas autorizadas.</p>',undefined,400);
      const approved=await oauth.approveConsent(req,handle);
      const auth=approved.request;
      if (auth.resource!==cfg.resource || auth.codeChallengeMethod!=='S256' || !auth.scope.includes(SCOPE) || auth.scope.some(s=>![SCOPE,'offline_access'].includes(s)) || !cfg.redirects.includes(auth.redirectUri)) return page('<h1>Pedido não autorizado</h1>',approved.headers,400);
      const {redirectTo}=await oauth.completeAuthorization({request:auth,userId:String(user.sub),metadata:{label:'Lucri relatórios somente leitura'},scope:auth.scope,props:{usuario_id:user.sub,sessao_versao:user.versao,clientes:clients,revogacao_versao:identity.revogacaoVersao}});
      approved.headers.set('Location',redirectTo);
      return new Response(null,{status:302,headers:approved.headers});
    } catch (error) {
      if (error instanceof AuthorizationError) return page('<h1>Autorização inválida ou expirada</h1><p>Reinicie a conexão no ChatGPT.</p>',undefined,400);
      console.error(JSON.stringify({evento:'mcp_consentimento_indisponivel'}));
      return page('<h1>Autorização temporariamente indisponível</h1><p>Tente novamente mais tarde.</p>',undefined,503);
    }
  });
  app.all('*',()=>Response.json({erro:'Não encontrado.'},{status:404,headers:{'Cache-Control':'no-store'}}));
  return app;
}

/** OAuth 2.1 da Cloudflare cuida de PKCE, cookies de consentimento, códigos, refresh e revogação. */
export function createProvider(env) {
  const cfg=config(env);if (!cfg) return null;
  const consent=consentApp(cfg);
  return new OAuthProvider({
    onError:()=>{console.warn(JSON.stringify({evento:'mcp_oauth_pedido_rejeitado'}));},
    apiRoute:'/mcp',authorizeEndpoint:'/oauth/authorize',tokenEndpoint:'/oauth/token',clientRegistrationEndpoint:'/oauth/register',
    accessTokenTTL:900,refreshTokenTTL:86400*7,scopesSupported:[SCOPE,'offline_access'],requiredScopes:[SCOPE],
    resourceMetadata:{resource:cfg.resource,authorization_servers:[cfg.issuer]},
    // DCR com callback exato evita downloads de metadados CIMD/SSRF e atende a conexão privada do ChatGPT.
    clientIdMetadataDocumentEnabled:false,
    clientRegistrationCallback:({clientMetadata})=>{
      const redirects=clientMetadata.redirect_uris;
      if (!Array.isArray(redirects) || !redirects.length || redirects.some(uri=>!cfg.redirects.includes(uri))) return {description:'Use somente o callback exato do ChatGPT autorizado pela Lucri.'};
    },
    tokenExchangeCallback:async options=>{
      if (options.resource!==cfg.resource || !options.requestedScope.includes(SCOPE) || !await resolveIdentity(options.env,options.props)) throw new OAuthError('invalid_grant',{description:'A autorização do Cockpit foi revogada ou mudou.'});
    },
    apiHandler:{async fetch(req,bindings,ctx){
      if (!ctx.auth?.scope.includes(SCOPE)) return Response.json({erro:'Escopo insuficiente.'},{status:403,headers:{'WWW-Authenticate':`Bearer error="insufficient_scope", scope="${SCOPE}"`}});
      const identity=await resolveIdentity(bindings,ctx.props);
      if (!identity) return Response.json({erro:'Autorização revogada.'},{status:401,headers:{'WWW-Authenticate':`Bearer error="invalid_token", resource_metadata="${cfg.issuer}/.well-known/oauth-protected-resource/mcp"`}});
      return handleMcp(req,bindings,identity);
    }},
    defaultHandler:{fetch:(req,bindings,ctx)=>consent.fetch(req,bindings,ctx)},
  });
}

/** Rotas próprias fora do CSRF do Cockpit; apenas consentimento autenticado usa cookies. */
export async function dispatchMcp(request,env,ctx) {
  const cfg=config(env);
  if (!cfg) return Response.json({erro:'Integração indisponível.'},{status:404,headers:{'Cache-Control':'no-store'}});
  const url=new URL(request.url),origin=request.headers.get('Origin');
  if (url.origin!==cfg.issuer || (origin && ![cfg.issuer,'https://chatgpt.com'].includes(origin))) return Response.json({erro:'Origem não permitida.'},{status:403});
  if (url.pathname.startsWith('/oauth/') && request.method==='POST') {
    const ip=request.headers.get('CF-Connecting-IP')??'origem-desconhecida';
    const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(ip));
    const key=Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
    if (!await dentroDoLimite(env.DB,`mcp-oauth:${key}`,60,60)) return Response.json({erro:'Limite de tentativas.'},{status:429,headers:{'Retry-After':'60'}});
  }
  try { return await createProvider(env).fetch(request,env,ctx); }
  catch {
    console.error(JSON.stringify({evento:'mcp_autenticacao_indisponivel'}));
    return Response.json({erro:'Integração temporariamente indisponível.'},{status:503,headers:{'Cache-Control':'no-store'}});
  }
}
