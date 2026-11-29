/** Diagnósticos com provedores, identidades e tokens exclusivamente fictícios. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { diagnosticoSeguro, diagnosticoHttp, diagnosticoLocal } from '../src/utils/diagnostico.js';
import { renovarToken } from '../src/contaazul/oauth.js';
import { obterAccessTokenValido } from '../src/contaazul/tokenManager.js';
import { buscarContasAReceber } from '../src/contaazul/api.js';
import { registrarErro, listarRegistros } from '../src/db/registros.js';
import worker from '../src/index.js';
import { sign } from 'hono/jwt';

const env={CONTA_AZUL_CLIENT_ID:'client-ficticio',CONTA_AZUL_CLIENT_SECRET:'SEGREDO_FICTICIO_NUNCA_LOGAR'};
const privateText='PAYLOAD_FINANCEIRO_FICTICIO_NUNCA_LOGAR';
const interval={de:'2026-11-01',ate:'2026-11-30'};
/** Garante que nem mensagens, causas, bodies ou credenciais entram no erro. */
function noLeak(error) {
 const all=JSON.stringify(error)+' '+error.message+' '+error.stack;
 assert.doesNotMatch(all,/SEGREDO_FICTICIO_NUNCA_LOGAR|PAYLOAD_FINANCEIRO_FICTICIO_NUNCA_LOGAR|refresh-sensivel|access-sensivel/);
 assert.equal(error.cause,undefined);
}

test('allowlist rejeita campos livres e números fora dos limites',()=>{
 const d=diagnosticoSeguro({...diagnosticoHttp(503,'renovacao_token'),message:privateText,url:privateText,body:privateText,status_origem:999,codigo_oauth:privateText,tentativas:99,duracao_ms:-1});
 assert.deepEqual(Object.keys(d),['versao','origem','etapa','tipo','status_origem','tentativas','duracao_ms','codigo_oauth','motivo','recurso']);
 assert.equal(d.status_origem,null);assert.equal(d.codigo_oauth,null);assert.equal(d.tentativas,null);assert.equal(d.duracao_ms,null);
 assert.equal(diagnosticoSeguro({versao:1,origem:privateText,etapa:'operacao',tipo:'REDE'}),null);
 assert.ok(!JSON.stringify(d).includes(privateText));
});
for(const [status,code,type] of [[503,'server_error','HTTP_PROVEDOR'],[429,'temporarily_unavailable','LIMITE_PROVEDOR'],[400,'invalid_grant','AUTORIZACAO_RECUSADA'],[401,'invalid_client','CONFIGURACAO_INTEGRACAO']]){
 test(`OAuth distingue resposta ${status}/${code}, sem gravar corpo`,async t=>{
  const fetch=t.mock.method(globalThis,'fetch',async()=>Response.json({error:code,error_description:privateText,refresh_token:'refresh-sensivel'},{status}));
  await assert.rejects(renovarToken(env,'refresh-sensivel'),error=>{
   assert.equal(error.diagnostico.origem,'resposta_conta_azul');assert.equal(error.diagnostico.etapa,'renovacao_token');
   assert.equal(error.diagnostico.tipo,type);assert.equal(error.diagnostico.status_origem,status);assert.equal(error.diagnostico.codigo_oauth,code);
   assert.equal(error.diagnostico.tentativas,1);assert.ok(error.diagnostico.duracao_ms>=0);noLeak(error);return true;
  });assert.equal(fetch.mock.callCount(),1);
 });
}
test('OAuth sem resposta HTTP registra comunicação, sem atribuir culpa',async t=>{
 t.mock.method(globalThis,'fetch',async()=>{throw new TypeError(privateText);});
 await assert.rejects(renovarToken(env,'refresh-sensivel'),error=>{
  assert.equal(error.diagnostico.origem,'comunicacao');assert.equal(error.diagnostico.tipo,'REDE');assert.equal(error.diagnostico.status_origem,null);noLeak(error);return true;
 });
});
test('configuração ausente é local e resposta OAuth inválida é distinguida',async t=>{
 const fetch=t.mock.method(globalThis,'fetch',async()=>Response.json({access_token:'access-sensivel',expires_in:0}));
 await assert.rejects(renovarToken({},'refresh-sensivel'),e=>e.diagnostico.origem==='cockpit'&&e.diagnostico.tipo==='CONFIGURACAO_INTEGRACAO');
 assert.equal(fetch.mock.callCount(),0);
 await assert.rejects(renovarToken(env,'refresh-sensivel'),e=>{assert.equal(e.diagnostico.tipo,'RESPOSTA_INVALIDA');assert.equal(e.diagnostico.status_origem,200);noLeak(e);return true;});
});
test('sucesso preserva renovação e refresh omitido/numérico em string',async t=>{
 t.mock.method(globalThis,'fetch',async()=>Response.json({access_token:'access-sensivel',expires_in:'3600'}));
 const token=await renovarToken(env,'refresh-sensivel');
 assert.equal(token.accessToken,'access-sensivel');assert.equal(token.refreshToken,'refresh-sensivel');assert.ok(Date.parse(token.expiraEm)>Date.now());
});

/** D1 mínimo para isolar erros locais e a recuperação concorrente já existente. */
function connectionDb({readError=false,writeError=false,recovered=false}={}) {
 let reads=0;
 return {prepare(sql){return {bind(){return this;},async first(){
  if(readError)throw new Error(privateText);
  reads++;return {access_token:recovered&&reads>1?'token-concorrente':'access-sensivel',refresh_token:'refresh-sensivel',expira_em:recovered&&reads>1?'2099-01-01T00:00:00Z':'2000-01-01T00:00:00Z'};
 },async run(){assert.match(sql,/UPDATE conexoes_contaazul/);if(writeError)throw new Error(privateText);return {};}};}};
}
test('token manager preserva diagnóstico 503, sem confirmar revogação',async t=>{
 t.mock.method(globalThis,'fetch',async()=>Response.json({error:'server_error',error_description:privateText},{status:503}));
 await assert.rejects(obterAccessTokenValido(connectionDb(),env,7),e=>{
  assert.equal(e.name,'ContaAzulDesconectadaError');assert.equal(e.diagnostico.status_origem,503);assert.equal(e.diagnostico.etapa,'renovacao_token');noLeak(e);return true;
 });
});
test('erro ao ler ou salvar é identificado no Cockpit',async t=>{
 const fetch=t.mock.method(globalThis,'fetch',async()=>Response.json({access_token:'access-sensivel',expires_in:3600}));
 await assert.rejects(obterAccessTokenValido(connectionDb({readError:true}),env,7),e=>e.diagnostico.origem==='cockpit'&&e.diagnostico.etapa==='leitura_conexao');
 assert.equal(fetch.mock.callCount(),0);
 await assert.rejects(obterAccessTokenValido(connectionDb({writeError:true}),env,7),e=>{
  assert.equal(e.diagnostico.origem,'cockpit');assert.equal(e.diagnostico.etapa,'salvamento_tokens');assert.equal(e.diagnostico.status_origem,null);noLeak(e);return true;
 });
});
test('falha de refresh não remove recuperação por token concorrente',async t=>{
 t.mock.method(globalThis,'fetch',async()=>Response.json({error:'invalid_grant'},{status:400}));
 assert.equal(await obterAccessTokenValido(connectionDb({recovered:true}),env,7),'token-concorrente');
});
for(const status of [429,503])test(`consulta identifica HTTP ${status} e número de tentativas`,async t=>{
 const timer=globalThis.setTimeout;
 t.mock.method(globalThis,'setTimeout',(fn)=>timer(fn,0));
 const fetch=t.mock.method(globalThis,'fetch',async()=>new Response(privateText,{status}));
 await assert.rejects(buscarContasAReceber('access-sensivel',interval),e=>{
  assert.equal(e.diagnostico.status_origem,status);assert.equal(e.diagnostico.tentativas,4);assert.equal(e.diagnostico.recurso,'titulos_receber');assert.equal(e.diagnostico.etapa,'consulta_dados');noLeak(e);return true;
 });assert.equal(fetch.mock.callCount(),4);
});
test('consulta sem rede registra tentativas sem armazenar causa bruta',async t=>{
 const timer=globalThis.setTimeout;t.mock.method(globalThis,'setTimeout',fn=>timer(fn,0));
 t.mock.method(globalThis,'fetch',async()=>{throw new Error(privateText);});
 await assert.rejects(buscarContasAReceber('access-sensivel',interval),e=>{
  assert.equal(e.diagnostico.origem,'comunicacao');assert.equal(e.diagnostico.status_origem,null);assert.equal(e.diagnostico.tentativas,4);noLeak(e);return true;
 });
});

/** SQLite apenas em memória; mesmos esquemas existentes, nenhum acesso produtivo. */
function database(t){
 const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());
 const dir=new URL('../src/db/migrations/',import.meta.url);
 for(const n of readdirSync(dir).filter(n=>n.endsWith('.sql')&&!n.startsWith('._')).sort())sql.exec(readFileSync(new URL(n,dir),'utf8'));
 sql.exec("INSERT INTO clientes(id,nome) VALUES(7,'Empresa fictícia');INSERT INTO usuarios(id,email,senha_hash,papel,cliente_id) VALUES(1,'admin@example.test','hash','master',NULL),(2,'cliente@example.test','hash','cliente',7)");
 const db={prepare(query){let args=[];return {bind(...a){args=a;return this;},async first(){return sql.prepare(query).get(...args)??null;},async all(){return {results:sql.prepare(query).all(...args)};},async run(){const r=sql.prepare(query).run(...args);return {meta:{last_row_id:Number(r.lastInsertRowid)}};}};},async batch(statements){const result=[];for(const s of statements)result.push(await s.run());return result;}};
 return {db,sql};
}
test('diagnóstico persiste na coluna existente, é lido e não aceita forja do navegador',async t=>{
 const {db,sql}=database(t);const d={...diagnosticoHttp(503,'renovacao_token',{tentativas:1,duracao_ms:120}),body:privateText,access_token:'access-sensivel'};
 const event={requestId:'ref-ficticia',origem:'backend',codigo:'CONTA_AZUL_DESCONECTADA',operacao:'/api/clientes/:id/home',status:409,clienteId:7,detalhes:{diagnostico:d,payload:privateText}};
 await registrarErro(db,event);
 const result=await listarRegistros(db,'erros',{clienteId:7});
 assert.equal(result.itens[0].detalhes.diagnostico.status_origem,503);assert.equal(result.itens[0].status,409);
 await registrarErro(db,{...event,requestId:'relato-ficticio',origem:'frontend'});
 assert.equal(sql.prepare("SELECT detalhes_json FROM registros_erros WHERE request_id='relato-ficticio'").get().detalhes_json,null);
 assert.doesNotMatch(JSON.stringify(sql.prepare('SELECT * FROM registros_erros').all()),/PAYLOAD_FINANCEIRO|access-sensivel/);
 sql.exec("INSERT INTO registros_erros(request_id,origem,codigo,operacao) VALUES('antigo','backend','ERRO_INTERNO','/tarefas/historico')");
 assert.equal((await listarRegistros(db,'erros')).itens[0].detalhes,null);
});
test('API real registra o HTTP do provedor separado do HTTP legado, sem vazar detalhes',async t=>{
 const {db,sql}=database(t);
 sql.exec("INSERT INTO conexoes_contaazul(cliente_id,access_token,refresh_token,expira_em) VALUES(7,'access-sensivel','refresh-sensivel','2000-01-01T00:00:00Z')");
 t.mock.method(globalThis,'fetch',async()=>Response.json({error:'server_error',error_description:privateText},{status:503}));
 const logs=[];t.mock.method(console,'error',value=>logs.push(value));
 const secret='segredo-ficticio-do-teste';
 const token=await sign({sub:1,versao:1,exp:Math.floor(Date.now()/1000)+3600},secret);
 const r=await worker.fetch(new Request('https://api.example.test/api/clientes/7/home?de=2026-11-01&ate=2026-11-30',{headers:{Cookie:`lucri_sessao=${token}`}}),{...env,DB:db,JWT_SECRET:secret,APP_URL:'https://app.example.test'});
 assert.equal(r.status,409);
 const body=await r.json();assert.equal(body.erro,'conta_azul_desconectada');assert.ok(body.request_id);assert.equal(body.diagnostico,undefined);
 const row=sql.prepare('SELECT * FROM registros_erros').get();assert.equal(row.status,409);
 const d=JSON.parse(row.detalhes_json).diagnostico;assert.equal(d.status_origem,503);assert.equal(d.etapa,'renovacao_token');
 assert.doesNotMatch(JSON.stringify(logs)+JSON.stringify(row),/PAYLOAD_FINANCEIRO|SEGREDO_FICTICIO|access-sensivel|refresh-sensivel/);
 const client=await sign({sub:2,versao:1,exp:Math.floor(Date.now()/1000)+3600},secret);
 const denied=await worker.fetch(new Request('https://api.example.test/api/registros/erros',{headers:{Cookie:`lucri_sessao=${client}`}}),{DB:db,JWT_SECRET:secret});assert.equal(denied.status,403);
});

test('diagnóstico não impõe nova duração máxima ao token válido',async t=>{
 t.mock.method(globalThis,'fetch',async()=>Response.json({access_token:'access-sensivel',expires_in:63_072_000,refresh_token:null}));
 const token=await renovarToken(env,'refresh-sensivel');assert.equal(token.refreshToken,'refresh-sensivel');assert.ok(Date.parse(token.expiraEm)>Date.now()+31_536_000_000);
});
