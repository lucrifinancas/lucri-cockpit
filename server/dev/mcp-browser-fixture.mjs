/** Servidor HTTPS de reprodução: frontend real, Worker real e cadastros inteiramente fictícios.
 * Execute só localmente com certificados efêmeros em /private/tmp. Não usa Cloudflare ou ERP reais.
 * As duas origens têm sites diferentes para exercitar CORS e cookies SameSite=None; logs omitem tokens.
 */
import https from 'node:https';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { fixture, rpcResult } from '../test/helpers/mcp.js';
const cleanups=[];
const f=await fixture({after:fn=>cleanups.push(fn)});
const api='https://mcp.example.test:8844';
const app='https://cockpit.other.test:8844';
f.env.APP_URL=app;f.env.MCP_RESOURCE_URL=api+'/mcp';
// Piloto sintético: um único usuário e uma empresa; nenhum dado cadastral real.
f.env.MCP_GRANTS_JSON=JSON.stringify([{usuario_id:1,sessao_versao:1,clientes:[7]}]);
// Ative somente na reprodução administrativa para povoar 28 cadastros fictícios.
if(process.env.MCP_BROWSER_CLIENTS==='28'){for(let id=9;id<=34;id++)f.sql.prepare('INSERT INTO clientes(id,nome)VALUES(?,?)').run(id,'Empresa Fictícia '+String(id).padStart(2,'0'));}
const events=[];
let verifier='v'.repeat(50),clientId;
const webRoot=resolve('/private/tmp/lucri-mcp-browser-app');
const server=https.createServer({key:readFileSync('/private/tmp/lucri-mcp-browser-key.pem'),cert:readFileSync('/private/tmp/lucri-mcp-browser-cert.pem')},async(req,res)=>{
 try{
  const url=new URL(req.url,'https://'+req.headers.host);
  if(url.pathname==='/__results'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(events));return;}
  if(url.pathname==='/__start'){
   const reg=await f.fetch(api+'/oauth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({client_name:'ChatGPT — teste local fictício',redirect_uris:['https://chatgpt.com/connector_platform_oauth_redirect'],token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']})});
   const client=await reg.json();clientId=client.client_id;
   const challenge=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))).toString('base64url');
   const params=new URLSearchParams({client_id:clientId,response_type:'code',redirect_uri:'https://chatgpt.com/connector_platform_oauth_redirect',scope:'relatorios:read offline_access',state:'estado-ficticio-browser',code_challenge:challenge,code_challenge_method:'S256',resource:f.env.MCP_RESOURCE_URL});
   res.writeHead(302,{Location:api+'/oauth/authorize?'+params});res.end();return;
  }
  if(url.origin===app){
   let file=resolve(webRoot,'.'+url.pathname);if(!file.startsWith(webRoot+'/')||!existsSync(file)||!extname(file))file=resolve(webRoot,'index.html');
   res.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.svg':'image/svg+xml'})[extname(file)]??'application/octet-stream');res.end(readFileSync(file));return;
  }
  const chunks=[];for await(const part of req)chunks.push(part);
  const response=await f.fetch(url.href,{method:req.method,headers:req.headers,...(!['GET','HEAD'].includes(req.method)?{body:Buffer.concat(chunks)}:{})});
  const location=response.headers.get('Location');
  const event={method:req.method,path:url.pathname,origin:req.headers.origin??null,status:response.status,cookiePresent:Boolean(req.headers.cookie),referrerPolicy:response.headers.get('Referrer-Policy')};
  if(url.pathname==='/oauth/authorize'&&req.method==='POST'&&location){
   const code=new URL(location).searchParams.get('code');
   if(code){
    const issued=await f.fetch(api+'/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',client_id:clientId,code,code_verifier:verifier,redirect_uri:'https://chatgpt.com/connector_platform_oauth_redirect',resource:f.env.MCP_RESOURCE_URL})});
    event.tokenStatus=issued.status;
    if(issued.ok){const token=await issued.json();const listed=await f.fetch(f.env.MCP_RESOURCE_URL,{method:'POST',headers:{Authorization:'Bearer '+token.access_token,'Content-Type':'application/json',Accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'listar_clientes_autorizados',arguments:{}}})});event.mcpStatus=listed.status;const result=await rpcResult(listed);event.authorizedClients=result.result?.structuredContent?.clientes?.map(c=>c.id);}
   }
  }
  events.push(event);console.log(JSON.stringify(event));
  res.statusCode=response.status;
  for(const [key,value]of response.headers)if(key.toLowerCase()!=='set-cookie')res.setHeader(key,value);
  const cookies=response.headers.getSetCookie();if(cookies.length)res.setHeader('Set-Cookie',cookies);
  res.end(Buffer.from(await response.arrayBuffer()));
 }catch(error){console.error(error.message);res.statusCode=500;res.end('Falha no fixture fictício.');}
});
server.listen(8844,'127.0.0.1',()=>console.log('HTTPS fictício em 8844; /__start inicia OAuth.'));
/** Fecha somente os recursos em memória criados por este processo de reprodução. */
function close(){server.close();for(const fn of cleanups)fn();process.exit(0);}
process.on('SIGTERM',close);process.on('SIGINT',close);
