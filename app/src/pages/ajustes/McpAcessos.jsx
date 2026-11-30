import { useEffect, useState } from 'react';
import { apiFetch } from '../../api/client';
import { useConfirmLeave, usePendingChanges } from '../../hooks/usePendingChanges';
import './McpAcessos.css';

/** Seleções equivalentes não geram gravações nem descartes desnecessários. */
const ordered=ids=>[...ids].sort((a,b)=>a-b).join(',');
/** Permissões individuais do ChatGPT, administradas somente pela sessão master do Cockpit. */
export default function McpAcessos({users,onChanged}){
 const confirmLeave=useConfirmLeave();
 const [data,setData]=useState(null),[error,setError]=useState(null),[message,setMessage]=useState(null);
 const [revision,setRevision]=useState(0),[userId,setUserId]=useState(''),[query,setQuery]=useState('');
 const [draft,setDraft]=useState({habilitado:false,clientes:[]}),[busy,setBusy]=useState(false),[conflict,setConflict]=useState(false);
 useEffect(()=>{
  let cancelled=false;setError(null);
  apiFetch('/api/central-acessos/mcp').then(value=>{if(!cancelled){setData(value);setUserId(current=>current||String(value.meu_id));setConflict(false);}}).catch(err=>{if(!cancelled)setError(err.message);});
  return()=>{cancelled=true;};
 },[revision]);
 const saved=data?.permissoes.find(p=>p.usuario_id===Number(userId));
 useEffect(()=>{setDraft({habilitado:saved?.habilitado??false,clientes:saved?.clientes??[]});setQuery('');setError(null);},[data,userId,saved]);
 const user=users.find(u=>u.id===Number(userId));
 const catalog=data?.clientes.filter(c=>user?.papel!=='cliente'||c.id===user.cliente_id)??[];
 const visible=catalog.filter(c=>c.nome.toLocaleLowerCase('pt-BR').includes(query.trim().toLocaleLowerCase('pt-BR')));
 const staleSession=Boolean(saved&&user&&saved.sessao_versao!==user.sessao_versao);
 const dirty=staleSession||draft.habilitado!==(saved?.habilitado??false)||ordered(draft.clientes)!==ordered(saved?.clientes??[]);
 usePendingChanges(dirty,busy);
 const canEdit=Boolean(data?.banco&&user&&!busy);
 /** Troca de pessoa e recarga respeitam os rascunhos pendentes da Central. */
 function refresh(){if(confirmLeave())setRevision(v=>v+1);}
 /** Importa a configuração atual sem ampliar acesso ou reiniciar consentimentos existentes. */
 async function migrate(){
  setBusy(true);setError(null);
  try{await apiFetch('/api/central-acessos/mcp/inicializar',{method:'POST',body:JSON.stringify({confirmar:true})});setRevision(v=>v+1);onChanged();}
  catch(err){setError(err.message);}finally{setBusy(false);}
 }
 /** Revogação usa a mesma revisão do formulário; nenhuma alteração passa por ferramentas MCP. */
 async function save(next){
  if(next.habilitado&&!next.clientes.length){setError('Selecione ao menos uma empresa ou desative o acesso ao ChatGPT.');return;}
  setBusy(true);setError(null);setMessage(null);
  try{
   const result=await apiFetch(`/api/central-acessos/mcp/usuarios/${userId}`,{method:'PUT',body:JSON.stringify({...next,clientes:next.habilitado?next.clientes:[],versao:saved?.versao??0})});
   const updated=await apiFetch('/api/central-acessos/mcp');setData(updated);setConflict(false);onChanged();
   setMessage(!next.habilitado?'Acesso revogado. As conexões anteriores não podem mais consultar dados.':result.renovar_consentimento?'Permissões salvas. Reconecte o ChatGPT e autorize as empresas desejadas.':'Permissões salvas.');
  }catch(err){setError(err.message);setConflict(err.status===409);}finally{setBusy(false);}
 }
 return <section className="aj-card mcp-access" aria-labelledby="mcp-access-title" aria-busy={busy}>
  <h3 id="mcp-access-title" className="aj-card-titulo">Acesso ao ChatGPT</h3>
  <p className="aj-hint">Escolha quem pode usar a integração e quais empresas cada pessoa pode consultar. O acesso é somente de leitura.</p>
  {!data&&!error&&<p className="aj-hint" role="status">Carregando permissões…</p>}
  {data&&!data.banco&&<div className="mcp-access-migration"><p className="aj-hint">As permissões atuais serão preservadas ao ativar o gerenciamento pela Central. Nenhuma empresa será adicionada automaticamente.</p><button type="button" className="aj-btn-primario" disabled={busy||!data.schema_pronto} onClick={migrate}>{busy?'Importando…':'Importar permissões atuais'}</button>{!data.schema_pronto&&<p className="aj-hint">A atualização do servidor precisa ser concluída antes da importação.</p>}</div>}
  {data&&<>
   <div className="mcp-access-person"><label className="aj-campo">Pessoa autorizada<select value={userId} disabled={busy||!users.length} onChange={e=>{if(confirmLeave()){setUserId(e.target.value);setMessage(null);setConflict(false);}}}>{users.map(u=><option key={u.id} value={u.id}>{u.nome&&u.nome!==u.email?`${u.nome} · ${u.email}`:u.email}{u.ativo?'':' · Conta desativada'}</option>)}</select></label><button type="button" className="aj-btn-util" disabled={busy} onClick={refresh}>Atualizar permissões</button></div>
   {user&&<>
    <label className="mcp-access-toggle"><input type="checkbox" checked={draft.habilitado} disabled={!canEdit||!user.ativo} onChange={e=>setDraft({...draft,habilitado:e.target.checked})}/><span>Permitir que esta pessoa utilize o ChatGPT</span></label>
    {!user.ativo&&<p className="aj-hint">Esta conta está desativada. Você pode revogar o vínculo existente; ative a conta para conceder acesso.</p>}
    {staleSession&&<p className="aj-hint" role="status">A conta foi alterada. Salve as permissões e reconecte o ChatGPT para renovar o acesso.</p>}
    {user.papel==='cliente'&&<p className="aj-hint">Contas de clientes podem consultar somente a própria empresa.</p>}
    <fieldset className="mcp-access-companies" disabled={!canEdit||!draft.habilitado||!user.ativo}>
     <legend>Empresas permitidas</legend>
     <div className="mcp-access-toolbar"><label className="aj-campo">Buscar empresa<input type="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Nome da empresa"/></label><div className="mcp-access-actions"><button type="button" className="aj-btn-util" onClick={()=>setDraft({...draft,clientes:catalog.map(c=>c.id)})}>Selecionar todas ({catalog.length})</button><button type="button" className="aj-btn-util" onClick={()=>setDraft({...draft,clientes:[]})}>Desmarcar todas</button></div></div>
     <p className="aj-hint" role="status">{draft.clientes.length} de {catalog.length} empresas selecionadas</p>
     {query&&<p className="aj-hint">A seleção de todas considera a lista completa, inclusive as empresas fora da busca.</p>}
     {!catalog.length?<p className="aj-hint">Nenhuma empresa disponível para esta conta.</p>:!visible.length?<p className="aj-hint">Nenhuma empresa encontrada. Tente outro nome.</p>:<div className="mcp-access-company-list">{visible.map(c=><label key={c.id}><input type="checkbox" checked={draft.clientes.includes(c.id)} onChange={e=>setDraft({...draft,clientes:e.target.checked?[...draft.clientes,c.id]:draft.clientes.filter(id=>id!==c.id)})}/><span>{c.nome}</span></label>)}</div>}
    </fieldset>
    <p className="aj-hint">Novas empresas exigem renovar o consentimento no ChatGPT. Remover empresas ou revogar o acesso encerra as conexões MCP anteriores. Empresas cadastradas no futuro precisam ser selecionadas novamente.</p>
    <div className="mcp-access-actions"><button type="button" className="aj-btn-primario" disabled={!canEdit||!dirty||conflict} onClick={()=>save(draft)}>{busy?'Salvando…':'Salvar permissões do ChatGPT'}</button><button type="button" className="aj-btn-util" disabled={!canEdit||!saved?.habilitado} onClick={()=>save({habilitado:false,clientes:[]})}>Revogar acesso ao ChatGPT</button></div>
   </>}
  </>}
  {error&&<p className="pending-notice" role="alert">{error} <button type="button" className="aj-btn-util" disabled={busy} onClick={refresh}>Atualizar lista</button></p>}
  {message&&<p className="pending-notice" role="status">{message}</p>}
 </section>;
}
