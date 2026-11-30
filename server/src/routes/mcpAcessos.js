import { Hono } from 'hono';
import { exigirPapel } from '../auth/guard.js';
import { buscarUsuarioPorId } from '../db/usuarios.js';
import { listMcpAccess, migrateMcpAccess, saveMcpAccess, McpAccessError } from '../db/mcpPermissoes.js';

/** Gestão administrativa pelo Cockpit, fora do endpoint MCP exclusivamente de leitura. */
export const mcpAcessosRoutes=new Hono();
// O handler do subrouter trata validações antes do tratamento genérico de erros do Cockpit.
mcpAcessosRoutes.onError((error,c)=>{if(error instanceof McpAccessError)return c.json({erro:error.message},error.status);throw error;});
mcpAcessosRoutes.use('*',exigirPapel('master'));
mcpAcessosRoutes.use('*',async(c,next)=>{
 c.header('Cache-Control','private, no-store');
 if(c.get('usuario').acesso_assistido)return c.json({erro:'Use sua própria conta administrativa.'},403);
 return next();
});
/** Limita o corpo administrativo e trata JSON inválido sem expor detalhes do servidor. */
async function bodyOf(c){try{const text=await c.req.text();return new TextEncoder().encode(text).length<=16384?JSON.parse(text):null;}catch{return null;}}
mcpAcessosRoutes.get('/',async c=>c.json({...await listMcpAccess(c.env),meu_id:c.get('usuario').sub}));
mcpAcessosRoutes.post('/inicializar',async c=>{
 const body=await bodyOf(c);if(body?.confirmar!==true)return c.json({erro:'Confirme a importação das permissões atuais.'},400);
 return c.json(await migrateMcpAccess(c.env,c.get('usuario').sub,c.get('requestId')));
});
mcpAcessosRoutes.put('/usuarios/:id',async c=>{
 const raw=c.req.param('id'),id=Number(raw);
 if(!/^[1-9]\d*$/.test(raw)||!Number.isSafeInteger(id))return c.json({erro:'Usuário inválido.'},400);
 const user=await buscarUsuarioPorId(c.env.DB,id);if(!user)return c.json({erro:'Usuário não encontrado.'},404);
 return c.json(await saveMcpAccess(c.env,user,await bodyOf(c),c.get('usuario').sub,c.get('requestId')));
});
