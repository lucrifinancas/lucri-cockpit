import { legacyGrants } from '../mcp/legacy.js';

/** Lê o modo sem cache: ausência da migração permite compatibilidade, erros de banco falham fechados. */
export async function mcpMode(db) {
  try { return {schema_pronto:true,banco:Boolean(await db.prepare('SELECT id FROM mcp_config WHERE id=1').first())}; }
  catch(error){if(/no such table: mcp_config\b/.test(String(error)))return {schema_pronto:false,banco:false};throw error;}
}
const selection=`SELECT p.*, (SELECT json_group_array(cliente_id) FROM
 (SELECT cliente_id FROM mcp_empresas WHERE usuario_id=p.usuario_id ORDER BY cliente_id)) AS empresas_json FROM mcp_permissoes p`;
/** Normaliza a seleção persistida sem expor identificadores internos de transação. */
function normalized(row){return row?{usuario_id:row.usuario_id,habilitado:Boolean(row.habilitado),sessao_versao:row.sessao_versao,versao:row.versao,revogacao_versao:row.revogacao_versao,clientes:JSON.parse(row.empresas_json)}:null;}
/** Consulta um vínculo atual em uma única fotografia SQL, sem fallback legado após a migração. */
export async function storedMcpGrant(db,userId){return normalized(await db.prepare(selection+' WHERE p.usuario_id=?').bind(userId).first());}
/** Acesso efetivo por usuário: após ativar o banco, o secret legado deixa de ser autoridade. */
export async function mcpGrant(env,userId){
  const mode=await mcpMode(env.DB);
  if(mode.banco){const grant=await storedMcpGrant(env.DB,userId);return grant?.habilitado?grant:null;}
  const grant=legacyGrants(env)?.find(g=>g.usuario_id===userId);
  return grant?{...grant,habilitado:true,versao:0,revogacao_versao:0}:null;
}
/** Lista administrativa dos clientes cadastrados e dos vínculos; não lê dados financeiros. */
export async function listMcpAccess(env){
  const mode=await mcpMode(env.DB);
  const {results:clientes}=await env.DB.prepare('SELECT id,nome FROM clientes ORDER BY nome').all();
  const permissoes=mode.banco?(await env.DB.prepare(selection+' ORDER BY p.usuario_id').all()).results.map(normalized):(legacyGrants(env)??[]).map(g=>({...g,habilitado:true,versao:0,revogacao_versao:0}));
  return {...mode,origem:mode.banco?'banco':'ambiente',clientes,permissoes};
}
/** Erro administrativo seguro; status informa o código HTTP sem SQL ou configuração privada. */
export class McpAccessError extends Error{constructor(message,status=400){super(message);this.status=status;}}
/** Importa todos os vínculos legados e muda a autoridade de forma atômica, idempotente e auditada. */
export async function migrateMcpAccess(env,actor,requestId){
  const mode=await mcpMode(env.DB);
  if(!mode.schema_pronto)throw new McpAccessError('A migração de permissões ainda não foi instalada no servidor.',503);
  if(mode.banco)return {ok:true,ja_migrado:true};
  const grants=legacyGrants(env);
  if(grants===null)throw new McpAccessError('Não foi possível validar as permissões atuais. A configuração existente foi preservada.',409);
  for(const grant of grants){
    if(!await env.DB.prepare('SELECT id FROM usuarios WHERE id=?').bind(grant.usuario_id).first())throw new McpAccessError('Uma conta da configuração atual não está cadastrada. Revise antes de migrar.',409);
    const found=await env.DB.prepare('SELECT count(*) AS n FROM clientes WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(grant.clientes)).first();
    if(found.n!==grant.clientes.length)throw new McpAccessError('Uma empresa da configuração atual não está cadastrada. Revise antes de migrar.',409);
  }
  const operation=crypto.randomUUID();
  const gate='EXISTS(SELECT 1 FROM mcp_config WHERE id=1 AND alteracao_id=?)';
  const statements=[env.DB.prepare('INSERT OR IGNORE INTO mcp_config(id,alteracao_id,atualizado_por)VALUES(1,?,?)').bind(operation,actor)];
  for(const grant of grants){
    statements.push(env.DB.prepare(`INSERT INTO mcp_permissoes(usuario_id,habilitado,sessao_versao,versao,revogacao_versao,alteracao_id,atualizado_por) SELECT ?,1,?,1,0,?,? WHERE ${gate}`).bind(grant.usuario_id,grant.sessao_versao,operation+':'+grant.usuario_id,actor,operation));
    statements.push(env.DB.prepare(`INSERT INTO mcp_empresas(usuario_id,cliente_id) SELECT ?,value FROM json_each(?) WHERE ${gate}`).bind(grant.usuario_id,JSON.stringify(grant.clientes),operation));
    statements.push(env.DB.prepare(`INSERT INTO auditoria_usuarios(ator_id,usuario_id,acao,detalhes_json,request_id) SELECT ?,?,'mcp_importado',?,? WHERE ${gate}`).bind(actor,grant.usuario_id,JSON.stringify({origem:'ambiente',clientes:grant.clientes}),requestId,operation));
  }
  statements.push(env.DB.prepare(`INSERT INTO auditoria_usuarios(ator_id,usuario_id,acao,detalhes_json,request_id) SELECT ?,?,'mcp_gestao_ativada',?,? WHERE ${gate}`).bind(actor,actor,JSON.stringify({usuarios:grants.length}),requestId,operation));
  await env.DB.batch(statements);
  return {ok:true};
}
/** Atualiza vínculo e auditoria na mesma transação; CAS evita sobrescrever alterações de outro administrador. */
export async function saveMcpAccess(env,user,body,actor,requestId){
  if(!(await mcpMode(env.DB)).banco)throw new McpAccessError('Importe as permissões atuais antes de alterar acessos.',409);
  if(!body||Object.keys(body).some(key=>!['habilitado','clientes','versao'].includes(key))||typeof body.habilitado!=='boolean'||!Number.isSafeInteger(body.versao)||body.versao<0||!Array.isArray(body.clientes)||body.clientes.length>1000||body.clientes.some(id=>!Number.isSafeInteger(id)||id<=0))throw new McpAccessError('Selecione uma situação e empresas válidas.');
  const clients=[...new Set(body.clientes)].sort((a,b)=>a-b);
  if((body.habilitado&&!clients.length)||(!body.habilitado&&clients.length))throw new McpAccessError('Selecione ao menos uma empresa para ativar ou revogue o acesso.');
  if(body.habilitado&&user.ativo!==1)throw new McpAccessError('Ative a conta antes de autorizar o ChatGPT.',409);
  if(user.papel==='cliente'&&clients.some(id=>id!==user.cliente_id))throw new McpAccessError('Uma conta de cliente só pode acessar sua própria empresa.',403);
  const count=await env.DB.prepare('SELECT count(*) AS n FROM clientes WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(clients)).first();
  if(count.n!==clients.length)throw new McpAccessError('Uma empresa não está mais cadastrada. Atualize a lista.',409);
  const before=await storedMcpGrant(env.DB,user.id);
  if((before?.versao??0)!==body.versao)throw new McpAccessError('As permissões mudaram. Atualize antes de salvar.',409);
  const removed=(before?.clientes??[]).filter(id=>!clients.includes(id));
  const added=clients.filter(id=>!before?.clientes.includes(id));
  if(before&&before.habilitado===body.habilitado&&before.sessao_versao===user.sessao_versao&&!removed.length&&!added.length)return {ok:true,sem_alteracoes:true};
  const revocation=(before?.revogacao_versao??0)+(removed.length||before?.habilitado&&!body.habilitado?1:0);
  const operation=crypto.randomUUID();
  const write=before?env.DB.prepare(`UPDATE mcp_permissoes SET habilitado=?,sessao_versao=?,versao=versao+1,revogacao_versao=?,alteracao_id=?,atualizado_por=?,atualizado_em=datetime('now') WHERE usuario_id=? AND versao=?`).bind(body.habilitado?1:0,user.sessao_versao,revocation,operation,actor,user.id,body.versao):env.DB.prepare('INSERT OR IGNORE INTO mcp_permissoes(usuario_id,habilitado,sessao_versao,versao,revogacao_versao,alteracao_id,atualizado_por)VALUES(?,?,?,1,?,?,?)').bind(user.id,body.habilitado?1:0,user.sessao_versao,revocation,operation,actor);
  const gate='EXISTS(SELECT 1 FROM mcp_permissoes WHERE usuario_id=? AND alteracao_id=?)';
  const details={antes:before,depois:{habilitado:body.habilitado,clientes:clients,revogacao_versao:revocation},adicionadas:added,removidas:removed};
  const results=await env.DB.batch([write,
    env.DB.prepare(`DELETE FROM mcp_empresas WHERE usuario_id=? AND ${gate}`).bind(user.id,user.id,operation),
    env.DB.prepare(`INSERT INTO mcp_empresas(usuario_id,cliente_id) SELECT ?,value FROM json_each(?) WHERE ${gate}`).bind(user.id,JSON.stringify(clients),user.id,operation),
    env.DB.prepare(`INSERT INTO auditoria_usuarios(ator_id,usuario_id,acao,detalhes_json,request_id) SELECT ?,?,?,?,? WHERE ${gate}`).bind(actor,user.id,body.habilitado?'mcp_permissoes_alteradas':'mcp_revogado',JSON.stringify(details),requestId,user.id,operation),
  ]);
  if(!results[0].meta.changes)throw new McpAccessError('As permissões mudaram. Atualize antes de salvar.',409);
  return {ok:true,renovar_consentimento:added.length>0||removed.length>0||before?.sessao_versao!==user.sessao_versao,conexoes_revogadas:revocation!==(before?.revogacao_versao??0)};
}
