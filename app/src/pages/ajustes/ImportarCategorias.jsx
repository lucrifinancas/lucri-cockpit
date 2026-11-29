import { useRef, useState } from 'react';
import { UploadSimple } from '@phosphor-icons/react';
import { apiFetch } from '../../api/client';
import { useConfirmLeave, usePendingChanges } from '../../hooks/usePendingChanges';
import { lerBaseCategorias, previaCategorias } from '../../data/importCategories';

/** Importação por nomes com prévia local; só a confirmação explícita escreve no backend. */
export default function ImportarCategorias({ clienteId, nomeCliente, onAberta, onAplicada }) {
  const input = useRef(null);
  const confirmLeave = useConfirmLeave();
  const [previa, setPrevia] = useState(null);
  const [selecionadas, setSelecionadas] = useState(new Set());
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState('');
  const [mensagem, setMensagem] = useState('');
  usePendingChanges(Boolean(previa), ocupado);

  /** Limita o arquivo, valida sua estrutura e consulta somente o catálogo da empresa escolhida. */
  async function carregar(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setErro(''); setMensagem(''); setOcupado(true); onAberta(true);
    try {
      if (file.size > 512_000) throw new Error('Use um arquivo JSON de até 500 KB.');
      const base = lerBaseCategorias(await file.text());
      const [categorias, despesas, receitas] = await Promise.all([
        apiFetch(`/api/clientes/${clienteId}/categorias`),
        apiFetch(`/api/clientes/${clienteId}/maes`),
        apiFetch(`/api/clientes/${clienteId}/maes-receita`),
      ]);
      const rows = previaCategorias(base, categorias, { DESPESA: despesas, RECEITA: receitas });
      setPrevia(rows);
      setSelecionadas(new Set(rows.filter(row => row.status === 'Disponível' && !row.piloto).map(row => row.key)));
    } catch (error) {
      setErro(error.message); onAberta(false);
    } finally { setOcupado(false); }
  }

  /** Envia apenas IDs da empresa de destino; o servidor revalida e não substitui vínculos. */
  async function aplicar() {
    setOcupado(true); setErro('');
    try {
      const ligacoes = previa.filter(row => selecionadas.has(row.key) && row.status === 'Disponível').map(row => ({
        tipo: row.tipo, categoria_id: String(row.categoria_id), categoria_nome: row.categoria_nome, categoria_pai: row.categoria_pai,
      }));
      const result = await apiFetch(`/api/clientes/${clienteId}/categorias/importar`, { method: 'POST', body: JSON.stringify({ ligacoes }) });
      setMensagem(`${result.adicionadas} ligações adicionadas em ${nomeCliente}. ${result.mantidas} configurações existentes mantidas.`);
      setPrevia(null); onAberta(false); onAplicada();
    } catch (error) {
      setErro(`${error.message} As configurações existentes são preservadas; recarregue a base para conferir antes de tentar novamente.`);
    } finally { setOcupado(false); }
  }

  /** Mantém o editor original intacto quando a pessoa cancela a prévia. */
  function cancelar() { setPrevia(null); setErro(''); onAberta(false); }

  return (
    <div className="aj-importar">
      <input ref={input} type="file" accept=".json,application/json" hidden onChange={carregar} aria-label="Arquivo JSON da base de categorias" />
      {!previa && <button type="button" className="aj-btn-util" disabled={!clienteId || ocupado} onClick={() => { if (confirmLeave()) input.current.click(); }}>
        <UploadSimple size={16} aria-hidden="true" /> {ocupado ? 'Conferindo a base…' : 'Importar base com ligações'}
      </button>}
      {!previa && <p className="aj-hint">Escolha o JSON da base Lucri. Confira as ligações antes de aplicar nesta empresa.</p>}
      {previa && <section className="aj-importar-previa" aria-label="Prévia da importação">
        <h3>Conferir ligações para {nomeCliente}</h3>
        <p className="aj-hint">Somente categorias com nome e tipo correspondentes podem ser ligadas. Configurações existentes são mantidas. Grupos necessários serão criados.</p>
        <p className="aj-hint">As regras do piloto ficam desmarcadas: revise cada uma antes de selecionar.</p>
        <p role="status">{selecionadas.size} ligações selecionadas · {previa.length - selecionadas.size} serão mantidas ou ignoradas.</p>
        <div className="aj-importar-tabela" tabIndex={0} role="region" aria-label="Lista de ligações da base">
          <table><thead><tr><th scope="col">Importar</th><th scope="col">Categoria filha</th><th scope="col">Categoria pai</th><th scope="col">Situação</th></tr></thead>
            <tbody>{previa.map(row => <tr key={row.key}>
              <td><input type="checkbox" aria-label={`Importar ${row.categoria_filha} (${row.tipo === 'DESPESA' ? 'despesa' : 'receita'})`} disabled={ocupado || row.status !== 'Disponível'} checked={selecionadas.has(row.key)} onChange={event => setSelecionadas(current => {
                const next = new Set(current); if (event.target.checked) next.add(row.key); else next.delete(row.key); return next;
              })} /></td>
              <td>{row.categoria_filha}<small>{row.tipo === 'DESPESA' ? 'Despesa' : 'Receita'}{row.piloto ? ' · Revisar regra da base' : ''}</small></td>
              <td>{row.categoria_pai ?? 'Sem grupo'}{row.status === 'Disponível' && row.novoGrupo && <small>Grupo será criado</small>}</td>
              <td>{row.status}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <div className="aj-importar-acoes">
          <button type="button" className="aj-btn-util" disabled={ocupado} onClick={cancelar}>Cancelar importação</button>
          <button type="button" className="aj-btn-primario" disabled={ocupado || !selecionadas.size} onClick={aplicar}>{ocupado ? 'Aplicando ligações…' : `Aplicar ${selecionadas.size} ligações em ${nomeCliente}`}</button>
        </div>
      </section>}
      {erro && <p className="aj-hint aj-erro" role="alert">{erro}</p>}
      {mensagem && <p className="aj-hint" role="status">{mensagem}</p>}
    </div>
  );
}
