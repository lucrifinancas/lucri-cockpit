/** Regressões com SQLite e identidades fictícias; não acessa Cloudflare ou contas reais. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, login, authorize, exchange, rpcResult } from './helpers/mcp.js';
import { registrarAtividade } from '../src/db/atividadeUsuarios.js';

/** Requisição local autenticada opcional, com origem exata do frontend fictício. */
function request(f,path,{cookie,method='GET',body}={}) {
 return f.fetch('https://mcp.example.test/api'+path,{method,headers:{Origin:f.env.APP_URL,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(body?{body:JSON.stringify(body)}:{})});
}
const activity=(f,id=3)=>f.sql.prepare('SELECT * FROM usuario_atividade WHERE usuario_id=?').get(id);

test('login correto grava UTC e método; senha incorreta e conta inativa não geram uso',async t=>{
 const f=await fixture(t);
 assert.equal((await request(f,'/auth/login',{method:'POST',body:{email:'cliente@example.test',senha:'incorreta'}})).status,401);
 assert.equal(activity(f),undefined);
 await login(f,'cliente@example.test');
 const row=activity(f);assert.equal(row.metodo_login,'senha');assert.match(row.ultimo_login_em,/Z$/);assert.equal(row.ultima_atividade_em,row.ultimo_login_em);
 f.sql.exec('UPDATE usuarios SET ativo=0 WHERE id=2');
 assert.equal((await request(f,'/auth/login',{method:'POST',body:{email:'analista@example.test',senha:'senha-ficticia-segura'}})).status,401);
 assert.equal(activity(f,2),undefined);
});

test('atividade limita gravação a cinco minutos e não altera último login nem retrocede',async t=>{
 const f=await fixture(t),at=value=>new Date('2026-12-07T'+value+'Z');
 await registrarAtividade(f.env.DB,3,{metodo:'senha',agora:at('12:00:00')});
 assert.equal((await registrarAtividade(f.env.DB,3,{agora:at('12:04:59')})).meta.changes,0);
 assert.equal((await registrarAtividade(f.env.DB,3,{agora:at('12:05:00')})).meta.changes,1);
 assert.equal(activity(f).ultima_atividade_em,'2026-12-07T12:05:00.000Z');
 assert.equal(activity(f).ultimo_login_em,'2026-12-07T12:00:00.000Z');
 await registrarAtividade(f.env.DB,3,{metodo:'google',agora:at('11:59:00')});
 assert.equal(activity(f).metodo_login,'senha');assert.equal(activity(f).ultima_atividade_em,'2026-12-07T12:05:00.000Z');
 await registrarAtividade(f.env.DB,3,{metodo:'google',agora:at('12:06:00')});
 assert.equal(activity(f).metodo_login,'google');
 await assert.rejects(()=>registrarAtividade(f.env.DB,3,{metodo:'mcp'}));
 f.sql.exec('UPDATE usuarios SET ativo=0 WHERE id=3');
 assert.equal((await registrarAtividade(f.env.DB,3,{agora:at('12:20:00')})).meta.changes,0);
});

test('sessão existente atualiza atividade sem inventar login; falha, sessão inválida e outra empresa não contam',async t=>{
 const f=await fixture(t),cookie=await login(f,'cliente@example.test');
 f.sql.exec('DELETE FROM usuario_atividade');
 assert.equal((await request(f,'/auth/me',{cookie})).status,200);
 assert.equal(activity(f).ultimo_login_em,null);assert.ok(activity(f).ultima_atividade_em);
 f.sql.exec('DELETE FROM usuario_atividade');
 assert.equal((await request(f,'/clientes/8/home',{cookie})).status,403);
 assert.equal((await request(f,'/perfil',{cookie:'lucri_sessao=invalida'})).status,401);
 assert.equal((await request(f,'/auth/me')).status,401);
 assert.equal(activity(f),undefined);
});

test('suporte assistido não simula login ou atividade do cliente e continua auditado',async t=>{
 const f=await fixture(t),cookie=await login(f);
 const support=await request(f,'/admin/usuarios/3/acessar',{cookie,method:'POST'});assert.equal(support.status,200);
 const assisted=support.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
 assert.equal((await request(f,'/auth/me',{cookie:cookie+'; '+assisted})).status,200);
 assert.equal((await request(f,'/perfil',{cookie:cookie+'; '+assisted})).status,200);
 assert.equal(activity(f),undefined);
 assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM auditoria_acessos WHERE acao='acesso_iniciado' AND usuario_id=3").get().n,1);
});

test('somente administrador vê as datas; acesso MCP não atualiza uso do Cockpit',async t=>{
 const f=await fixture(t),client=await login(f,'cliente@example.test'),analyst=await login(f,'analista@example.test'),admin=await login(f);
 for(const cookie of [client,analyst])assert.equal((await request(f,'/central-acessos/usuarios',{cookie})).status,403);
 const res=await request(f,'/central-acessos/usuarios',{cookie:admin});assert.equal(res.status,200);
 assert.equal(res.headers.get('Cache-Control'),'private, no-store');
 const user=(await res.json()).usuarios.find(u=>u.id===3);assert.equal(user.metodo_login,'senha');assert.ok(user.ultimo_login_em);assert.equal(user.senha_hash,undefined);
 const auth=await authorize(f),tokens=await (await exchange(f,auth)).json();
 f.sql.exec('DELETE FROM usuario_atividade');
 const rpc=await f.fetch(f.env.MCP_RESOURCE_URL,{method:'POST',headers:{Authorization:'Bearer '+tokens.access_token,'Content-Type':'application/json',Accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'listar_clientes_autorizados',arguments:{}}})});
 assert.equal(rpc.status,200);assert.ok((await rpcResult(rpc)).result);
 assert.equal(f.sql.prepare('SELECT COUNT(*) AS n FROM usuario_atividade').get().n,0);
});

test('Google registra só callback válido com e-mail verificado e conta ativa',async t=>{
 const f=await fixture(t);let verified=true;
 t.mock.method(globalThis,'fetch',async input=>{
  const url=String(input);
  if(url==='https://oauth2.googleapis.com/token')return Response.json({access_token:'ficticio'});
  if(url==='https://www.googleapis.com/oauth2/v3/userinfo')return Response.json({email:'cliente@example.test',email_verified:verified});
  throw new Error('Rede externa proibida no teste');
 });
 const callback=()=>f.fetch('https://mcp.example.test/api/auth/google/callback?code=ficticio&state=teste',{headers:{Cookie:'google_oauth_state=teste'}});
 assert.equal((await callback()).status,302);assert.equal(activity(f).metodo_login,'google');
 f.sql.exec('DELETE FROM usuario_atividade');verified=false;
 assert.equal((await callback()).status,302);assert.equal(activity(f),undefined);
 verified=true;f.sql.exec('UPDATE usuarios SET ativo=0 WHERE id=3');
 assert.equal((await callback()).status,302);assert.equal(activity(f),undefined);
});

test('troca de senha não é novo login e falha de telemetria não impede autenticação',async t=>{
 const f=await fixture(t),cookie=await login(f,'cliente@example.test');
 const old=activity(f).ultimo_login_em;
 const response=await request(f,'/auth/alterar-senha',{cookie,method:'POST',body:{senha_atual:'senha-ficticia-segura',senha_nova:'outra-senha-ficticia'}});
 assert.equal(response.status,200);assert.equal(activity(f).ultimo_login_em,old);
 f.sql.exec('DROP TABLE usuario_atividade');
 const logs=[];t.mock.method(console,'error',value=>logs.push(value));
 await login(f);assert.ok(logs.some(line=>line.includes('falha_registro_atividade')));
 assert.ok(logs.every(line=>!line.includes('senha-ficticia')&&!line.includes('admin@example')));
});
