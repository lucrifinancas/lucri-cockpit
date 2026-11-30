/** Lê somente vínculos legados explícitos; configuração inválida nunca concede acesso. */
export function legacyGrants(env) {
  try {
    const grants=JSON.parse(env.MCP_GRANTS_JSON);
    const id=value=>Number.isSafeInteger(value)&&value>0;
    if(!Array.isArray(grants)||grants.length>200||grants.some(g=>!id(g?.usuario_id)||!id(g.sessao_versao)||!Array.isArray(g.clientes)||!g.clientes.length||g.clientes.length>100||g.clientes.some(value=>!id(value))))return null;
    if(new Set(grants.map(g=>g.usuario_id)).size!==grants.length)return null;
    return grants.map(g=>({...g,clientes:[...new Set(g.clientes)].sort((a,b)=>a-b)}));
  }catch{return null;}
}
