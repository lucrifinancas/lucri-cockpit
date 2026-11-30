import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { criarHashSenha } from '../../src/auth/senha.js';

// Node não possui o módulo nativo cloudflare:workers. Só a classe-base é adaptada nos testes;
// OAuth, PKCE, criptografia, consentimento e SDK MCP são as implementações reais das bibliotecas.
registerHooks({resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'data:text/javascript,export class WorkerEntrypoint { constructor(ctx,env){this.ctx=ctx;this.env=env;} }',shortCircuit:true};
  return next(specifier,context);
}});
const {default:worker}=await import('../../src/index.js');

/** KV efêmero compatível com o provider oficial; não tem conexão com Cloudflare ou dados reais. */
export class MemoryKV {
  data=new Map();
  async get(key,options){const entry=this.data.get(key);if(!entry||entry.expiry&&entry.expiry<Date.now())return null;const value=entry.value;return (options==='json'||options?.type==='json')?JSON.parse(value):value;}
  async put(key,value,options={}){this.data.set(key,{value,metadata:options.metadata,expiry:options.expirationTtl?Date.now()+options.expirationTtl*1000:options.expiration?options.expiration*1000:0});}
  async delete(key){this.data.delete(key);}
  async list({prefix=''}={}){return {keys:[...this.data].filter(([key])=>key.startsWith(prefix)).map(([name,value])=>({name,metadata:value.metadata})),list_complete:true,cursor:''};}
  async getWithMetadata(key,options){return {value:await this.get(key,options),metadata:this.data.get(key)?.metadata??null};}
}

/** Banco em memória, usuários fictícios e transporte fetch inteiramente dentro do processo de teste. */
export async function fixture(t){
 const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());
 const dir=new URL('../../src/db/migrations/',import.meta.url);
 for(const name of readdirSync(dir).filter(n=>n.endsWith('.sql')&&!n.startsWith('._')).sort())sql.exec(readFileSync(new URL(name,dir),'utf8'));
 sql.exec("INSERT INTO clientes(id,nome)VALUES(7,'Empresa Piloto Fictícia'),(8,'Empresa Não Selecionada'); INSERT INTO usuarios(id,email,senha_hash,papel,cliente_id)VALUES(1,'admin@example.test','hash','master',NULL),(2,'analista@example.test','hash','analista',NULL),(3,'cliente@example.test','hash','cliente',7)");
 const hash=await criarHashSenha('senha-ficticia-segura');sql.prepare('UPDATE usuarios SET senha_hash=?').run(hash);
 const db={prepare(query){let args=[];return{bind(...values){args=values;return this;},async first(){return sql.prepare(query).get(...args)??null;},async all(){return{results:sql.prepare(query).all(...args)};},async run(){const r=sql.prepare(query).run(...args);return{meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}};}};},async batch(statements){sql.exec('BEGIN');try{const r=[];for(const s of statements)r.push(await s.run());sql.exec('COMMIT');return r;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 const env={DB:db,OAUTH_KV:new MemoryKV(),JWT_SECRET:'segredo-ficticio-para-testes-mcp',APP_URL:'https://app.example.test',MCP_ENABLED:'true',MCP_RESOURCE_URL:'https://mcp.example.test/mcp',MCP_GRANTS_JSON:JSON.stringify([1,2,3].map(usuario_id=>({usuario_id,sessao_versao:1,clientes:[7,8]})))};
 const fetch=async(input,init)=>worker.fetch(input instanceof Request&&!init?input:new Request(input,init),env,{waitUntil(p){p.catch(()=>{});},passThroughOnException(){}});
 return {sql,env,fetch};
}

/** Lê JSON e/ou SSE como um cliente MCP, sem imprimir corpos que possam conter tokens. */
export async function rpcResult(response){
 const text=await response.text();
 if(text.startsWith('event:')||text.startsWith('data:'))return JSON.parse(text.split('\n').find(line=>line.startsWith('data:')).slice(5).trim());
 return JSON.parse(text);
}

/** Login real do Cockpit com senha e banco fictícios; a sessão resultante fica só em memória. */
export async function login(f,email='admin@example.test'){
 const res=await f.fetch('https://mcp.example.test/api/auth/login',{method:'POST',headers:{Origin:f.env.APP_URL,'Content-Type':'application/json'},body:JSON.stringify({email,senha:'senha-ficticia-segura'})});
 if(res.status!==200)throw new Error(`Login fictício falhou: ${res.status}`);
 return res.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
}

/** OAuth fictício público/confidencial; reutiliza cadastro para reconsentir ou pausa antes do envio para testar revogação. */
export async function authorize(f,{email,clients=[7],verifier='v'.repeat(50),decision='approve',scope='relatorios:read offline_access',authMethod='none',client:existingClient,submitImmediately=true}={}){
 const registration=existingClient?null:await f.fetch('https://mcp.example.test/oauth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({client_name:'Cliente de teste <script>inofensivo</script>',redirect_uris:['https://chatgpt.com/connector_platform_oauth_redirect'],token_endpoint_auth_method:authMethod,grant_types:['authorization_code','refresh_token'],response_types:['code']})});
 if(registration&&registration.status!==201)throw new Error(`Registro fictício falhou: ${registration.status} ${await registration.text()}`);
 const client=existingClient??await registration.json();
 const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier)));const challenge=Buffer.from(bytes).toString('base64url');
 const params=new URLSearchParams({client_id:client.client_id,response_type:'code',redirect_uri:'https://chatgpt.com/connector_platform_oauth_redirect',scope,state:'estado-ficticio',code_challenge:challenge,code_challenge_method:'S256',resource:f.env.MCP_RESOURCE_URL});
 const session=await login(f,email);const consent=await f.fetch('https://mcp.example.test/oauth/authorize?'+params,{headers:{Cookie:session}});
 const html=await consent.text();if(consent.status!==200)throw new Error(`Consentimento fictício falhou: ${consent.status}`);
 const handle=html.match(/name="handle" value="([^"]+)"/)?.[1];
 const user=html.match(/name="usuario" value="([^"]+)"/)?.[1];const version=html.match(/name="versao" value="([^"]+)"/)?.[1];
 const cookies=consent.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
 const revocation=html.match(/name="revogacao" value="([^"]+)"/)?.[1];
 const form=new URLSearchParams({handle,usuario:user,versao:version,revogacao:revocation,decision});for(const id of clients)form.append('cliente',String(id));
 const submit=()=>f.fetch('https://mcp.example.test/oauth/authorize',{method:'POST',headers:{Origin:'https://mcp.example.test','Content-Type':'application/x-www-form-urlencoded',Cookie:session+'; '+cookies},body:form.toString()});
 const approved=submitImmediately?await submit():null;
 return {client,approved,submit,html,session,params,verifier,referrerPolicy:consent.headers.get('Referrer-Policy'),csp:consent.headers.get('Content-Security-Policy'),code:new URL(approved?.headers.get('Location')??'https://example.test').searchParams.get('code')};
}

/** Troca PKCE usando somente endpoints locais do fixture; credenciais não saem do processo. */
export async function exchange(f,a,overrides={}){
 return f.fetch('https://mcp.example.test/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',client_id:a.client.client_id,code:a.code,code_verifier:a.verifier,redirect_uri:'https://chatgpt.com/connector_platform_oauth_redirect',resource:f.env.MCP_RESOURCE_URL,...overrides})});
}

/** Dados do ERP inteiramente fictícios; só GET é aceito e todos os demais destinos são recusados. */
export function mockContaAzul(t,f){
 f.sql.exec("INSERT INTO conexoes_contaazul(cliente_id,access_token,refresh_token,expira_em)VALUES(7,'erp-ficticio','refresh-ficticio','2099-01-01T00:00:00Z')");
 t.mock.method(globalThis,'fetch',async(input,init={})=>{
  const url=new URL(String(input));if(url.origin!=='https://api-v2.contaazul.com'||init.method&&init.method!=='GET')throw new Error('Destino ou escrita proibida no teste');
  const p=url.pathname;
  if(p.endsWith('/categorias-dre'))return Response.json({itens:[{codigo:'R',descricao:'Receitas',categorias_financeiras:[{id:'income'}]},{codigo:'D',descricao:'Despesas',categorias_financeiras:[{id:'cost'}]},{codigo:'L',descricao:'Resultado',indica_totalizador:true}]});
  if(p.endsWith('/categorias'))return Response.json({itens:[{id:'income',nome:'Serviços fictícios',tipo:'RECEITA'},{id:'cost',nome:'Despesas fictícias',tipo:'DESPESA'}],itens_totais:2});
  if(p.endsWith('/saldo-atual'))return Response.json({saldo_atual:240.5});
  if(p.endsWith('/conta-financeira'))return Response.json({itens:[{id:'conta1',nome:'Conta fictícia',banco:'FICTICIO',ativo:true,tipo:'CONTA_CORRENTE',agencia:'agencia-privada',numero:'conta-privada'}],itens_totais:1});
  const income=p.includes('contas-a-receber');const total=income?120:70,paid=income?100:60;
  return Response.json({itens:[{id:income?'r1':'p1',descricao:'Contraparte confidencial fictícia',total,pago:paid,nao_pago:total-paid,status_traduzido:'ATRASADO',data_vencimento:'2026-10-10',data_competencia:'2026-10-01',categorias:[{id:income?'income':'cost',nome:income?'Serviços fictícios':'Despesas fictícias'}],cliente:{nome:'Pessoa privada'},fornecedor:{nome:'Fornecedor privado'}}],itens_totais:1,totais:{todos:total,pago:{valor:paid},vencido:{valor:total-paid}}});
 });
}
