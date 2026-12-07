/** Regressões da migração de endereços OAuth; nenhum token ou credencial real é utilizado. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { gerarUrlAutorizacao, trocarCodePorToken, renovarToken } from '../src/contaazul/oauth.js';
const env={CONTA_AZUL_CLIENT_ID:'client-ficticio',CONTA_AZUL_CLIENT_SECRET:'segredo-ficticio',CONTA_AZUL_REDIRECT_URI:'https://api.example.test/api/contaazul/callback'};

test('autorização usa login atual com query dentro do fragmento e preserva state e callback',()=>{
 const state='state-ficticio + / ? & =';
 const url=new URL(gerarUrlAutorizacao(env,state));
 assert.equal(url.origin,'https://login.contaazul.com');assert.equal(url.pathname,'/');assert.equal(url.search,'');
 const [route,query]=url.hash.slice(1).split('?');assert.equal(route,'/oauth/authorize');
 const params=new URLSearchParams(query);assert.equal(params.get('response_type'),'code');
 assert.equal(params.get('client_id'),env.CONTA_AZUL_CLIENT_ID);assert.equal(params.get('redirect_uri'),env.CONTA_AZUL_REDIRECT_URI);assert.equal(params.get('state'),state);
 assert.equal(params.get('scope'),'openid profile aws.cognito.signin.user.admin');assert.equal(params.has('client_secret'),false);
});

for(const grant of ['authorization_code','refresh_token'])test(`endpoint atual para ${grant} mantém autenticação Basic e formulário`,async t=>{
 let seen;
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  seen={url,options};return Response.json({access_token:'access-ficticio',refresh_token:'refresh-novo-ficticio',expires_in:3600});
 });
 const result=grant==='authorization_code'?await trocarCodePorToken(env,'code-ficticio'):await renovarToken(env,'refresh-ficticio');
 assert.equal(seen.url,'https://api-v2.contaazul.com/oauth/token');assert.equal(seen.options.method,'POST');
 assert.equal(seen.options.headers.Authorization,'Basic '+btoa('client-ficticio:segredo-ficticio'));
 assert.equal(seen.options.headers['Content-Type'],'application/x-www-form-urlencoded');
 assert.equal(seen.options.body.get('grant_type'),grant);
 if(grant==='authorization_code'){assert.equal(seen.options.body.get('redirect_uri'),env.CONTA_AZUL_REDIRECT_URI);assert.equal(seen.options.body.get('code'),'code-ficticio');}
 else assert.equal(seen.options.body.get('refresh_token'),'refresh-ficticio');
 assert.equal(result.refreshToken,'refresh-novo-ficticio');
});

test('reconexão fictícia mantém isolamento e state de uso único até salvar o callback',async t=>{
 const {fixture,login}=await import('./helpers/mcp.js');
 const f=await fixture(t);Object.assign(f.env,env);
 const cookie=await login(f);
 const res=await f.fetch('https://mcp.example.test/api/contaazul/autorizar/7',{headers:{Cookie:cookie}});assert.equal(res.status,200);
 const {url}=await res.json();const params=new URLSearchParams(new URL(url).hash.split('?')[1]);const state=params.get('state');assert.ok(state);
 let calls=0;t.mock.method(globalThis,'fetch',async target=>{
  assert.equal(target,'https://api-v2.contaazul.com/oauth/token');calls++;
  return Response.json({access_token:'access-callback-ficticio',refresh_token:'refresh-callback-ficticio',expires_in:3600});
 });
 const callback='https://mcp.example.test/api/contaazul/callback?code=code-ficticio&state='+encodeURIComponent(state);
 const first=await f.fetch(callback);assert.equal(first.status,302);assert.equal(first.headers.get('Location'),f.env.APP_URL+'/ajustes?contaazul=sucesso');
 assert.equal(f.sql.prepare('SELECT COUNT(*) AS n FROM conexoes_contaazul WHERE cliente_id=7').get().n,1);
 assert.equal(f.sql.prepare('SELECT COUNT(*) AS n FROM conexoes_contaazul WHERE cliente_id=8').get().n,0);
 const reused=await f.fetch(callback);assert.equal(reused.headers.get('Location'),f.env.APP_URL+'/ajustes?contaazul=erro');assert.equal(calls,1);
});
