import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, login, authorize, exchange, rpcResult } from './helpers/mcp.js';
import { resolveIdentity } from '../src/mcp/config.js';
import { handleMcp } from '../src/routes/mcpRelatorios.js';

/** Requisições da Central usam cookies e Origin do aplicativo, nunca tokens do MCP. */
async function setup(t){
 const f=await fixture(t);f.env.MCP_GRANTS_JSON=JSON.stringify([{usuario_id:1,sessao_versao:1,clientes:[7]}]);
 const cookie=await login(f);
 const admin=(path='',method='GET',body)=>f.fetch('https://mcp.example.test/api/central-acessos/mcp'+path,{method,headers:{Origin:f.env.APP_URL,Cookie:cookie,'Content-Type':'application/json'},...(body!==undefined?{body:JSON.stringify(body)}:{})});
 return {...f,admin};
}
/** Chamada MCP passa pelo OAuth real, inclusive verificação do grant persistido. */
const rpc=(f,token,name,args={})=>f.fetch(f.env.MCP_RESOURCE_URL,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',Accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
/** Importa a configuração fictícia somente pelo endpoint administrativo autenticado. */
async function migrate(f){const res=await f.admin('/inicializar','POST',{confirmar:true});assert.equal(res.status,200,await res.clone().text());}

test('migração preserva consentimento existente, ignora secret após ativação e é idempotente',async t=>{
 const f=await setup(t),a=await authorize(f),issued=await exchange(f,a),tokens=await issued.json();
 let current=await f.admin();assert.equal(current.status,200);assert.equal((await current.json()).origem,'ambiente');
 await migrate(f);
 const identity=await resolveIdentity(f.env,{usuario_id:1,sessao_versao:1,clientes:[7]});assert.deepEqual(identity.clientes,[7]);
 delete f.env.MCP_GRANTS_JSON;
 const list=await rpcResult(await rpc(f,tokens.access_token,'listar_clientes_autorizados'));assert.deepEqual(list.result.structuredContent.clientes.map(c=>c.id),[7]);
 const count=f.sql.prepare('SELECT count(*) n FROM auditoria_usuarios').get().n;
 await migrate(f);assert.equal(f.sql.prepare('SELECT count(*) n FROM auditoria_usuarios').get().n,count);
 const data=await (await f.admin()).json();assert.equal(data.origem,'banco');assert.equal(data.permissoes.length,1);assert.equal(data.clientes.length,2);
});

test('novas empresas exigem novo consentimento; remoção revoga tokens e reativação não recupera tokens antigos',async t=>{
 const f=await setup(t),a=await authorize(f),oldTokens=await (await exchange(f,a)).json();await migrate(f);
 let save=await f.admin('/usuarios/1','PUT',{habilitado:true,clientes:[7,8],versao:1});assert.equal(save.status,200);assert.equal((await save.json()).renovar_consentimento,true);
 let list=await rpcResult(await rpc(f,oldTokens.access_token,'listar_clientes_autorizados'));assert.deepEqual(list.result.structuredContent.clientes.map(c=>c.id),[7]);
 let forbidden=await rpcResult(await rpc(f,oldTokens.access_token,'consultar_historico_mensal',{cliente_id:8,mes_final:'2026-10',meses:1}));assert.equal(forbidden.result.isError,true);
 const fresh=await authorize(f,{clients:[7,8],client:a.client}),freshTokens=await (await exchange(f,fresh)).json();
 list=await rpcResult(await rpc(f,freshTokens.access_token,'listar_clientes_autorizados'));assert.deepEqual(list.result.structuredContent.clientes.map(c=>c.id).sort(),[7,8]);
 // O provider substitui a concessão anterior do mesmo app após o novo consentimento.
 assert.equal((await rpc(f,oldTokens.access_token,'listar_clientes_autorizados')).status,401);
 save=await f.admin('/usuarios/1','PUT',{habilitado:true,clientes:[7],versao:2});assert.equal(save.status,200);assert.equal((await save.json()).conexoes_revogadas,true);
 assert.equal((await rpc(f,freshTokens.access_token,'listar_clientes_autorizados')).status,401);
 save=await f.admin('/usuarios/1','PUT',{habilitado:true,clientes:[7,8],versao:3});assert.equal(save.status,200);
 assert.equal((await rpc(f,freshTokens.access_token,'listar_clientes_autorizados')).status,401);
 const refresh=await f.fetch('https://mcp.example.test/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',refresh_token:freshTokens.refresh_token,client_id:fresh.client.client_id,resource:f.env.MCP_RESOURCE_URL})});assert.equal(refresh.status,400);
});

test('revogação total prevalece sobre secret e impede emissão e reutilização de OAuth',async t=>{
 const f=await setup(t),a=await authorize(f),tokens=await (await exchange(f,a)).json();await migrate(f);
 const res=await f.admin('/usuarios/1','PUT',{habilitado:false,clientes:[],versao:1});assert.equal(res.status,200);
 assert.equal((await rpc(f,tokens.access_token,'listar_clientes_autorizados')).status,401);
 const consent=await f.fetch('https://mcp.example.test/oauth/authorize?'+a.params,{headers:{Cookie:a.session}});assert.equal(consent.status,403);
 const audit=f.sql.prepare("SELECT detalhes_json FROM auditoria_usuarios WHERE acao='mcp_revogado'").get();assert.deepEqual(JSON.parse(audit.detalhes_json).removidas,[7]);
});

test('só administrador sem visão assistida gerencia MCP, e CSRF continua obrigatório',async t=>{
 const f=await setup(t);
 for(const email of ['analista@example.test','cliente@example.test']){
  const cookie=await login(f,email);
  for(const [path,method]of [['','GET'],['/inicializar','POST'],['/usuarios/1','PUT']]){
   const res=await f.fetch('https://mcp.example.test/api/central-acessos/mcp'+path,{method,headers:{Cookie:cookie,Origin:f.env.APP_URL,'Content-Type':'application/json'},...(method==='GET'?{}:{body:'{}'})});assert.equal(res.status,403);
  }
 }
 const cookie=await login(f);
 for(const origin of ['null','https://atacante.example.test',null]){
  const res=await f.fetch('https://mcp.example.test/api/central-acessos/mcp/inicializar',{method:'POST',headers:{Cookie:cookie,...(origin?{Origin:origin}:{}),'Content-Type':'application/json'},body:'{"confirmar":true}'});assert.equal(res.status,403);
 }
 assert.equal(f.sql.prepare('SELECT count(*) n FROM mcp_config').get().n,0);
});

test('seleção valida contas/clientes e revisão impede sobrescrita silenciosa',async t=>{
 const f=await setup(t);await migrate(f);
 for(const body of [{habilitado:true,clientes:[],versao:1},{habilitado:true,clientes:[999],versao:1},{habilitado:true,clientes:['7'],versao:1},{habilitado:false,clientes:[7],versao:1},{habilitado:true,clientes:[7],versao:1,revogacao_versao:0}]){
  const res=await f.admin('/usuarios/1','PUT',body);assert.ok([400,409].includes(res.status),await res.text());
 }
 assert.equal((await f.admin('/usuarios/3','PUT',{habilitado:true,clientes:[8],versao:0})).status,403);
 assert.equal((await f.admin('/usuarios/3','PUT',{habilitado:true,clientes:[7],versao:0})).status,200);
 const res=await f.admin('/usuarios/1','PUT',{habilitado:true,clientes:[7,8],versao:1});assert.equal(res.status,200);
 assert.equal((await f.admin('/usuarios/1','PUT',{habilitado:false,clientes:[],versao:1})).status,409);
 assert.deepEqual((await (await f.admin()).json()).permissoes.find(p=>p.usuario_id===1).clientes,[7,8]);
});

test('falha de auditoria reverte permissões; falha de migração conserva o modo legado',async t=>{
 const f=await setup(t);
 f.sql.exec("CREATE TRIGGER bloquear_auditoria BEFORE INSERT ON auditoria_usuarios WHEN NEW.acao='mcp_gestao_ativada' BEGIN SELECT RAISE(ABORT,'auditoria indisponivel'); END;");
 assert.equal((await f.admin('/inicializar','POST',{confirmar:true})).status,500);
 assert.equal(f.sql.prepare('SELECT count(*) n FROM mcp_config').get().n,0);assert.equal(f.sql.prepare('SELECT count(*) n FROM mcp_permissoes').get().n,0);
 assert.deepEqual((await resolveIdentity(f.env,{usuario_id:1,sessao_versao:1,clientes:[7]})).clientes,[7]);
 f.sql.exec('DROP TRIGGER bloquear_auditoria');await migrate(f);
 f.sql.exec("CREATE TRIGGER bloquear_alteracao BEFORE INSERT ON auditoria_usuarios WHEN NEW.acao='mcp_permissoes_alteradas' BEGIN SELECT RAISE(ABORT,'auditoria indisponivel'); END;");
 assert.equal((await f.admin('/usuarios/1','PUT',{habilitado:true,clientes:[7,8],versao:1})).status,500);
 const stored=await (await f.admin()).json();assert.deepEqual(stored.permissoes[0].clientes,[7]);assert.equal(stored.permissoes[0].versao,1);
});

test('remoção durante uma consulta impede o retorno do resultado em trânsito',async t=>{
 const f=await setup(t);await migrate(f);
 const identity=await resolveIdentity(f.env,{usuario_id:1,sessao_versao:1,clientes:[7]});
 const request=new Request(f.env.MCP_RESOURCE_URL,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'listar_clientes_autorizados',arguments:{}}})});
 const result=await rpcResult(await handleMcp(request,f.env,identity,{execute:async()=>{f.sql.exec('UPDATE mcp_permissoes SET habilitado=0 WHERE usuario_id=1');return {clientes:[{id:7,nome:'Não deve sair'}]};}}));
 assert.equal(result.result.isError,true);assert.ok(!JSON.stringify(result).includes('Não deve sair'));
});

test('todos os 28 clientes são cadastrados e selecionados dinamicamente, sem wildcard para futuros clientes',async t=>{
 const f=await setup(t);for(let id=9;id<=34;id++)f.sql.prepare('INSERT INTO clientes(id,nome)VALUES(?,?)').run(id,'Empresa Fictícia '+id);
 await migrate(f);const catalog=await (await f.admin()).json();assert.equal(catalog.clientes.length,28);
 const ids=catalog.clientes.map(c=>c.id);assert.equal((await f.admin('/usuarios/1','PUT',{habilitado:true,clientes:ids,versao:1})).status,200);
 f.sql.exec("INSERT INTO clientes(id,nome)VALUES(35,'Nova empresa não autorizada')");
 const stored=await (await f.admin()).json();assert.equal(stored.permissoes[0].clientes.length,28);assert.ok(!stored.permissoes[0].clientes.includes(35));
});

test('ausência da migração mantém piloto existente; erro de banco nunca recorre ao secret',async t=>{
 const f=await setup(t);f.sql.exec('DROP TABLE mcp_empresas;DROP TABLE mcp_permissoes;DROP TABLE mcp_config;');
 assert.deepEqual((await resolveIdentity(f.env,{usuario_id:1,sessao_versao:1,clientes:[7]})).clientes,[7]);
 assert.equal((await f.admin('/inicializar','POST',{confirmar:true})).status,503);
});

test('administradores concorrentes não perdem permissões nem duplicam auditoria',async t=>{
 const f=await setup(t);await migrate(f);
 // Emula a serialização transacional do D1 para dois requests simultâneos na mesma conexão SQLite.
 const batch=f.env.DB.batch.bind(f.env.DB);let queue=Promise.resolve();
 f.env.DB.batch=statements=>{const pending=queue.then(()=>batch(statements));queue=pending.catch(()=>{});return pending;};
 const results=await Promise.all([f.admin('/usuarios/1','PUT',{habilitado:true,clientes:[7,8],versao:1}),f.admin('/usuarios/1','PUT',{habilitado:false,clientes:[],versao:1})]);
 assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
 assert.equal(f.sql.prepare("SELECT count(*) n FROM auditoria_usuarios WHERE acao IN ('mcp_permissoes_alteradas','mcp_revogado')").get().n,1);
 const state=await (await f.admin()).json();assert.equal(state.permissoes[0].versao,2);
});

test('erros de consulta de permissões falham fechados mesmo com secret legado válido',async t=>{
 const f=await setup(t);await migrate(f);
 const prepare=f.env.DB.prepare.bind(f.env.DB);
 f.env.DB.prepare=sql=>{if(sql==='SELECT id FROM mcp_config WHERE id=1')throw new Error('D1 temporariamente indisponível');return prepare(sql);};
 await assert.rejects(resolveIdentity(f.env,{usuario_id:1,sessao_versao:1,clientes:[7]}),/indisponível/);
});


test('token MCP válido não administra permissões e configuração legada inválida não concede acesso',async t=>{
 const f=await setup(t),a=await authorize(f),tokens=await (await exchange(f,a)).json();
 for(const method of ['GET','PUT']){
  const response=await f.fetch('https://mcp.example.test/api/central-acessos/mcp'+(method==='PUT'?'/usuarios/1':''),{method,headers:{Origin:f.env.APP_URL,Authorization:'Bearer '+tokens.access_token,'Content-Type':'application/json'},...(method==='PUT'?{body:'{}'}:{})});
  assert.equal(response.status,401);
 }
 f.env.MCP_GRANTS_JSON='configuracao-invalida';
 assert.equal(await resolveIdentity(f.env,{usuario_id:1,sessao_versao:1,clientes:[7]}),null);
 assert.equal((await f.admin('/inicializar','POST',{confirmar:true})).status,409);
 assert.equal(f.sql.prepare('SELECT count(*) n FROM mcp_config').get().n,0);
});


test('revogação invalida consentimento já aberto e contas desativadas não recebem novos acessos',async t=>{
 const f=await setup(t);f.env.MCP_GRANTS_JSON=JSON.stringify([{usuario_id:1,sessao_versao:1,clientes:[7,8]}]);
 const opened=await authorize(f,{submitImmediately:false});await migrate(f);
 assert.equal((await f.admin('/usuarios/1','PUT',{habilitado:true,clientes:[7],versao:1})).status,200);
 const approved=await opened.submit();assert.equal(approved.status,403);assert.equal(approved.headers.get('Location'),null);
 f.sql.exec('UPDATE usuarios SET ativo=0 WHERE id=2');
 assert.equal((await f.admin('/usuarios/2','PUT',{habilitado:true,clientes:[7],versao:0})).status,409);
 assert.equal((await f.admin('/usuarios/999','PUT',{habilitado:true,clientes:[7],versao:0})).status,404);
});


test('mudança na versão da conta exige revalidar vínculo e renovar consentimento',async t=>{
 const f=await setup(t);await migrate(f);
 assert.equal((await f.admin('/usuarios/2','PUT',{habilitado:true,clientes:[7],versao:0})).status,200);
 f.sql.exec('UPDATE usuarios SET sessao_versao=2 WHERE id=2');
 assert.equal(await resolveIdentity(f.env,{usuario_id:2,sessao_versao:1,clientes:[7]}),null);
 assert.equal(await resolveIdentity(f.env,{usuario_id:2,sessao_versao:2,clientes:[7]}),null);
 const renewed=await f.admin('/usuarios/2','PUT',{habilitado:true,clientes:[7],versao:1});assert.equal(renewed.status,200);assert.equal((await renewed.json()).renovar_consentimento,true);
 assert.deepEqual((await resolveIdentity(f.env,{usuario_id:2,sessao_versao:2,clientes:[7]})).clientes,[7]);
 assert.equal(await resolveIdentity(f.env,{usuario_id:2,sessao_versao:1,clientes:[7]}),null);
});
