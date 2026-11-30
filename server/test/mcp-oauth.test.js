import test from 'node:test';
import assert from 'node:assert/strict';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { fixture, authorize, exchange, mockContaAzul, rpcResult } from './helpers/mcp.js';

/** Requisição MCP com Bearer; cookies e tokens Conta Azul nunca substituem o OAuth do conector. */
const rpc=(f,token,method,params={})=>f.fetch(f.env.MCP_RESOURCE_URL,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',...(token?{Authorization:`Bearer ${token}`}:{})},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});

test('descoberta e desafio não revelam dados; cookies/tokens de outra finalidade não dão acesso',async t=>{
 const f=await fixture(t);
 const challenge=await rpc(f,null,'tools/list');assert.equal(challenge.status,401);assert.match(challenge.headers.get('WWW-Authenticate'),/oauth-protected-resource/);
 const metadata=await f.fetch('https://mcp.example.test/.well-known/oauth-protected-resource/mcp');assert.equal(metadata.status,200);const meta=await metadata.json();assert.equal(meta.resource,f.env.MCP_RESOURCE_URL);
 const discovery=await f.fetch('https://mcp.example.test/.well-known/oauth-authorization-server');const oauth=await discovery.json();assert.ok(oauth.code_challenge_methods_supported.includes('S256'));assert.ok(oauth.scopes_supported.includes('offline_access'));
 assert.equal((await rpc(f,'token-conta-azul-ficticio','tools/list')).status,401);
 assert.equal((await f.fetch(f.env.MCP_RESOURCE_URL,{method:'POST',headers:{Cookie:'lucri_sessao=jwt-invalido','Content-Type':'application/json'},body:'{}'})).status,401);
 f.env.MCP_ENABLED='false';assert.equal((await rpc(f,null,'tools/list')).status,404);
});

test('OAuth real local: login → consentimento → PKCE → SDK MCP → consulta autorizada',async t=>{
 const f=await fixture(t);mockContaAzul(t,f);const a=await authorize(f);assert.equal(a.approved.status,302);assert.ok(a.code);assert.ok(a.html.includes('&#60;script&#62;'));assert.ok(!a.html.includes('<script>'));
 const issued=await exchange(f,a);assert.equal(issued.status,200);const tokens=await issued.json();assert.ok(tokens.access_token);assert.ok(tokens.refresh_token);
 const transport=new StreamableHTTPClientTransport(new URL(f.env.MCP_RESOURCE_URL),{fetch:f.fetch,requestInit:{headers:{Authorization:`Bearer ${tokens.access_token}`}}});
 const client=new Client({name:'teste-cliente-oficial',version:'1.0.0'});await client.connect(transport);t.after(()=>client.close());
 const list=await client.listTools();assert.equal(list.tools.length,8);assert.ok(list.tools.every(tool=>tool.annotations.readOnlyHint===true));assert.ok(list.tools.some(tool=>tool.name==='search'));assert.ok(list.tools.some(tool=>tool.name==='fetch'));
 const data=await client.callTool({name:'listar_clientes_autorizados',arguments:{}});assert.deepEqual(data.structuredContent.clientes,[{id:7,nome:'Empresa Piloto Fictícia'}]);
 const denied=await client.callTool({name:'consultar_historico_mensal',arguments:{cliente_id:8,mes_final:'2026-10',meses:1}});assert.equal(denied.isError,true);
 const search=await client.callTool({name:'search',arguments:{query:'2026-10'}});assert.equal(search.structuredContent.results.length,1);
 const history=await client.callTool({name:'consultar_historico_mensal',arguments:{cliente_id:7,mes_final:'2026-10',meses:2}});assert.ok(history.structuredContent.meses.every(m=>!m.disponivel&&m.receitas===null&&m.resultado===null));
 const refresh=await f.fetch('https://mcp.example.test/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',refresh_token:tokens.refresh_token,client_id:a.client.client_id,resource:f.env.MCP_RESOURCE_URL})});assert.equal(refresh.status,200);
 const refreshed=await refresh.json();assert.equal((await rpc(f,refreshed.access_token,'tools/list')).status,200);
 const summary=await client.callTool({name:'consultar_resumo_mensal',arguments:{cliente_id:7,mes:'2026-10'}});assert.equal(summary.structuredContent.resultado_gerencial,40);assert.equal(summary.structuredContent.base_temporal,'vencimento');assert.ok(summary.structuredContent.ressalvas.some(note=>note.includes('liquidação')));
 const account=await client.callTool({name:'consultar_saldos_atuais',arguments:{cliente_id:7}});assert.equal(account.structuredContent.saldo_consolidado_atual,240.5);assert.equal(account.structuredContent.saldos_historicos_disponiveis,false);assert.ok(!JSON.stringify(account).includes('conta-privada'));
 const report=await client.callTool({name:'fetch',arguments:{id:search.structuredContent.results[0].id}});assert.equal(JSON.parse(report.structuredContent.text).receitas_pagas,100);
 const forbidden=await client.callTool({name:'fetch',arguments:{id:'relatorio/8/2026-10'}});assert.equal(forbidden.isError,true);
 f.sql.exec('UPDATE usuarios SET sessao_versao=2 WHERE id=1');assert.equal((await rpc(f,refreshed.access_token,'tools/list')).status,401);
 assert.equal((await exchange(f,a)).status,400);assert.notEqual((await a.submit()).status,302);
});

test('PKCE incorreto, audiência diferente e callback malicioso são rejeitados',async t=>{
 const f=await fixture(t),a=await authorize(f);
 assert.equal((await exchange(f,a,{code_verifier:'errado'.repeat(10)})).status,400);
 assert.equal((await exchange(f,a,{resource:'https://outra.example.test/mcp'})).status,400);
 const register=await f.fetch('https://mcp.example.test/oauth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({redirect_uris:['https://atacante.example.test/callback'],client_name:'Malicioso'})});assert.equal(register.status,400);
 a.params.set('redirect_uri','https://atacante.example.test/');const redir=await f.fetch('https://mcp.example.test/oauth/authorize?'+a.params,{headers:{Cookie:a.session}});assert.equal(redir.status,400);assert.equal(redir.headers.get('Location'),null);
});

test('consentimento recusa tenant não autorizado e não concede nada quando negado',async t=>{
 const f=await fixture(t),forged=await authorize(f,{email:'cliente@example.test',clients:[8]});assert.equal(forged.approved.status,400);assert.equal(forged.code,null);
 const denied=await authorize(f,{decision:'deny'});assert.equal(denied.approved.status,302);assert.equal(new URL(denied.approved.headers.get('Location')).searchParams.get('error'),'access_denied');assert.equal(denied.code,null);
});

test('remoção de vínculo e bloqueio do usuário revogam tokens ativos e refresh',async t=>{
 const f=await fixture(t),a=await authorize(f),issued=await exchange(f,a),tokens=await issued.json();
 f.env.MCP_GRANTS_JSON=JSON.stringify([{usuario_id:1,sessao_versao:1,clientes:[8]}]);
 assert.equal((await rpc(f,tokens.access_token,'tools/list')).status,401);
 f.env.MCP_GRANTS_JSON=JSON.stringify([{usuario_id:1,sessao_versao:1,clientes:[7]}]);f.sql.exec('UPDATE usuarios SET ativo=0 WHERE id=1');
 const res=await f.fetch('https://mcp.example.test/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',refresh_token:tokens.refresh_token,client_id:a.client.client_id,resource:f.env.MCP_RESOURCE_URL})});assert.equal(res.status,400);
});

test('MCP legado, payload excessivo e métodos sem escrita têm comportamento explícito',async t=>{
 const f=await fixture(t),a=await authorize(f),issued=await exchange(f,a),tokens=await issued.json();
 const initialized=await rpc(f,tokens.access_token,'initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'legado-ficticio',version:'1.0.0'}});assert.equal(initialized.status,200);
 const body=await rpcResult(initialized);assert.equal(body.result.protocolVersion,'2025-11-25');
 const excess=await f.fetch(f.env.MCP_RESOURCE_URL,{method:'POST',headers:{Authorization:`Bearer ${tokens.access_token}`,'Content-Type':'application/json',Accept:'application/json, text/event-stream'},body:' '.repeat(65537)});assert.equal(excess.status,413);
 const missing=await rpc(f,tokens.access_token,'tools/call',{name:'apagar_cliente',arguments:{cliente_id:7}});const bad=await rpcResult(missing);assert.ok(bad.error||bad.result?.isError);
 const history=f.sql.prepare('SELECT COUNT(*) n FROM historico_mensal').get().n;assert.equal(history,0);
});

test('consentimento exige mesma origem, sessão e cookie de vínculo; nada é concedido por formulário forjado',async t=>{
 const f=await fixture(t),a=await authorize(f);
 const forged=await f.fetch('https://mcp.example.test/oauth/authorize',{method:'POST',headers:{Origin:'https://atacante.example.test','Content-Type':'application/x-www-form-urlencoded',Cookie:a.session},body:'decision=approve&cliente=8'});assert.equal(forged.status,403);
 const noSession=await f.fetch('https://mcp.example.test/oauth/authorize',{method:'POST',headers:{Origin:'https://mcp.example.test','Content-Type':'application/x-www-form-urlencoded'},body:'decision=approve&cliente=7'});assert.equal(noSession.status,401);
 const cookiesOnly=await f.fetch(f.env.MCP_RESOURCE_URL,{method:'POST',headers:{Cookie:a.session,'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})});assert.equal(cookiesOnly.status,401);
});

test('limites MCP e OAuth são explícitos e não liberam escrita financeira',async t=>{
 const f=await fixture(t),a=await authorize(f),issued=await exchange(f,a),tokens=await issued.json();
 const janela=Math.floor(Date.now()/1000/60);f.sql.prepare("INSERT INTO limite_taxa(chave,janela,contagem)VALUES('mcp:1',?,60)").run(janela);
 const res=await rpc(f,tokens.access_token,'tools/list');assert.equal(res.status,429);assert.equal(res.headers.get('Retry-After'),'60');
});

test('DRE exige opt-in e identidade interna mesmo quando um ID de documento é conhecido',async t=>{
 const f=await fixture(t);mockContaAzul(t,f);const a=await authorize(f),issued=await exchange(f,a),tokens=await issued.json();
 let list=await rpcResult(await rpc(f,tokens.access_token,'tools/list'));assert.ok(!list.result.tools.some(tool=>tool.name==='consultar_dre_gerencial'));
 f.env.MCP_DRE_ENABLED='true';list=await rpcResult(await rpc(f,tokens.access_token,'tools/list'));assert.ok(list.result.tools.some(tool=>tool.name==='consultar_dre_gerencial'));
 const dre=await rpcResult(await rpc(f,tokens.access_token,'tools/call',{name:'consultar_dre_gerencial',arguments:{cliente_id:7,mes:'2026-10'}}));assert.equal(dre.result.structuredContent.resultado_final,40);assert.equal(dre.result.structuredContent.homologacao_contabil,false);
 f.sql.exec("UPDATE usuarios SET papel='cliente',cliente_id=7 WHERE id=1");
 list=await rpcResult(await rpc(f,tokens.access_token,'tools/list'));assert.ok(!list.result.tools.some(tool=>tool.name==='consultar_dre_gerencial'));
 const blocked=await rpcResult(await rpc(f,tokens.access_token,'tools/call',{name:'consultar_dre_gerencial',arguments:{cliente_id:7,mes:'2026-10'}}));assert.ok(blocked.error||blocked.result?.isError);
});


test('cliente confidencial exige seu segredo além do PKCE',async t=>{
 const f=await fixture(t),a=await authorize(f,{authMethod:'client_secret_post'});
 assert.ok(a.client.client_secret);
 const missing=await exchange(f,a);assert.ok([400,401].includes(missing.status));
 const wrong=await exchange(f,a,{client_secret:'segredo-incorreto-ficticio'});assert.ok([400,401].includes(wrong.status));
 const valid=await exchange(f,a,{client_secret:a.client.client_secret});assert.equal(valid.status,200);
 const tokens=await valid.json();assert.equal((await rpc(f,tokens.access_token,'tools/list')).status,200);
});


test('política da página preserva Origin no formulário interno sem revelar o pedido a outro site',async t=>{
 const f=await fixture(t);
 const unauth=await f.fetch('https://mcp.example.test/oauth/authorize');
 assert.equal(unauth.headers.get('Referrer-Policy'),'same-origin');
 assert.match(unauth.headers.get('Content-Security-Policy'),/form-action 'self'/);
 const a=await authorize(f);assert.equal(a.referrerPolicy,'same-origin');assert.equal(a.approved.status,302);
 const formAction=a.csp.split(';').map(s=>s.trim()).find(s=>s.startsWith('form-action'));
 assert.equal(formAction,"form-action 'self' https://chatgpt.com/connector_platform_oauth_redirect");
 assert.ok(!a.csp.includes('https://chatgpt.com/connector/oauth/'));
 assert.ok(!a.csp.includes('*'));
 assert.equal(unauth.headers.get('Content-Security-Policy').split(';').map(s=>s.trim()).find(s=>s.startsWith('form-action')),"form-action 'self'");
});

test('Origin null, ausente ou externo não autoriza formulário OAuth mesmo com cookie válido',async t=>{
 const f=await fixture(t),a=await authorize(f);
 for(const origin of ['null','https://atacante.example.test','https://app.example.test',null]){
  const res=await f.fetch('https://mcp.example.test/oauth/authorize',{method:'POST',headers:{...(origin?{Origin:origin}:{}),'Content-Type':'application/x-www-form-urlencoded',Cookie:a.session},body:'decision=approve&cliente=7'});
  assert.equal(res.status,403,`Origem recusada: ${origin}`);
 }
});

test('correção OAuth não amplia CSRF da API normal para origem do MCP ou Origin null',async t=>{
 const f=await fixture(t);
 for(const origin of ['null','https://mcp.example.test',null]){
  const res=await f.fetch('https://mcp.example.test/api/auth/login',{method:'POST',headers:{...(origin?{Origin:origin}:{}),'Content-Type':'application/json'},body:JSON.stringify({email:'admin@example.test',senha:'senha-ficticia-segura'})});
  assert.equal(res.status,403);
 }
});
