// Integração MCP privada, somente leitura, para relatórios.
// Desabilitada até que um servidor OAuth compatível e os vínculos sejam configurados.
import { buscarClientePorId } from "../db/clientes.js";
import { obterAccessTokenValido } from "../contaazul/tokenManager.js";
import { computarMes } from "../contaazul/historico.js";
import { criarOrcamentoLeitura, buscarContasBancarias, buscarSaldoConta, buscarEstruturaDre, buscarContasAPagar, buscarContasAReceber, buscarCategorias } from "../contaazul/api.js";
import { normalizarLancamento } from "../contaazul/normalizar.js";
import { listarOverridesDespesa, listarMaesPorCategoria } from "../db/categoriaDespesa.js";
import { listarMaesPorCategoriaReceita } from "../db/categoriaReceita.js";
import { classificarDespesas, idsDeDespesa } from "../utils/despesas.js";

import { montarDre } from "../contaazul/dre.js";
/** Ressalvas acompanham cada relatório financeiro para impedir interpretação de caixa/contabilidade indevida. */
export const notes = [
  "Filtro por vencimento, não pela data efetiva de liquidação ou competência.",
  "Valores pagos e em aberto refletem a consulta/recálculo, não uma fotografia imutável do fechamento.",
  "Somente a primeira categoria de cada título é usada; resultado gerencial = receitas menos despesas classificadas.",
  "Não utilizar como saldo bancário histórico, faturamento de vendas ou DRE contábil.",
];
/** Intervalo civil inclusivo de um mês, sem conversão de vencimento para instante. */
export function monthRange(m) {
  const [y, n] = m.split("-").map(Number);
  return { de: m + "-01", ate: m + "-" + String(new Date(Date.UTC(y, n, 0)).getUTCDate()).padStart(2, "0") };
}
/** Meses solicitados em ordem, inclusive ausentes no histórico calculado. */
export function monthKeys(final, count) {
  const [y, n] = final.split("-").map(Number);
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(y, n - count + i, 1));
    return d.toISOString().slice(0, 7);
  });
}
/** Agrega por nomes sem alterar valores para esconder divergências. */
function aggregate(rows, subcategory) {
  const groups = new Map();
  for (const r of rows) {
    const mae = r.mae ?? "Sem mãe", categoria = r[subcategory] ?? "Sem categoria";
    const key = JSON.stringify([mae, categoria]);
    const val = r.valor_pago;
    if (typeof val !== "number" || !Number.isFinite(val)) throw new Error("valor_invalido");
    const entry = groups.get(key) ?? { mae, categoria, valor_pago: 0 };
    entry.valor_pago += val;
    groups.set(key, entry);
  }
  return [...groups.values()].sort((a, b) => b.valor_pago - a.valor_pago);
}
/** Executa consultas após validar o tenant; não grava histórico ou lançamentos financeiros. */
export async function execute(name, a, env, identity) {
  if (name === "listar_clientes_autorizados") {
    const placeholders = identity.clientes.map(() => "?").join(",");
    const { results } = await env.DB.prepare("SELECT id, nome FROM clientes WHERE id IN (" + placeholders + ") ORDER BY nome").bind(...identity.clientes).all();
    return { clientes: results.filter(Boolean).map(({ id, nome }) => ({ id, nome })) };
  }
  if (!identity.clientes.includes(a.cliente_id)) throw new Error("sem_acesso");
  const cliente = await buscarClientePorId(env.DB, a.cliente_id);
  if (!cliente) throw new Error("sem_acesso");
  const base = { moeda: 'BRL', fuso: 'America/Sao_Paulo', base_temporal: 'vencimento', cliente: { id: cliente.id, nome: cliente.nome }, origem: "Lucri Cockpit", consultado_em: new Date().toISOString(), ressalvas: notes };
  if (name === "consultar_historico_mensal") {
    const keys = monthKeys(a.mes_final, a.meses);
    const { results } = await env.DB.prepare("SELECT mes, receitas, despesas, vencidas, atualizado_em FROM historico_mensal WHERE cliente_id = ? AND mes IN (" + keys.map(() => "?").join(",") + ")").bind(cliente.id, ...keys).all();
    if (results.some(r => !['receitas', 'despesas', 'vencidas'].every(key => Number.isFinite(r[key])))) throw new Error('historico_invalido');
    const byMonth = new Map(results.map(r => [r.mes, r]));
    return { ...base, meses: keys.map(m => {
      const r = byMonth.get(m);
      return r ? { ...r, disponivel: true, resultado: r.receitas - r.despesas }
        : { mes: m, disponivel: false, receitas: null, despesas: null, resultado: null, vencidas: null, atualizado_em: null };
    }) };
  }
  const token = await obterAccessTokenValido(env.DB, env, cliente.id);
  if (!token) throw new Error("conta_azul_indisponivel");
  const leitura = criarOrcamentoLeitura();
  if (name === 'consultar_saldos_atuais') {
    const contas = await buscarContasBancarias(token, leitura);
    const saldos = await Promise.all(contas.itens.filter(c => c.ativo).map(async c => ({ id: c.id, nome: c.nome, banco: c.banco ?? null, tipo: c.tipo, saldo_atual: await buscarSaldoConta(token, c.id, leitura) })));
    return { ...base, base_temporal: 'consulta_atual', saldos_historicos_disponiveis: false, contas: saldos, saldo_consolidado_atual: saldos.reduce((s, c) => s + c.saldo_atual, 0) };
  }
  const periodo = monthRange(a.mes);
  if (name === 'consultar_contas_mensais') {
    const dados = await (a.tipo === 'pagar' ? buscarContasAPagar : buscarContasAReceber)(token, periodo, leitura);
    const items = dados.itens.slice(a.offset, a.offset + a.limite).map(item => {
      const l = normalizarLancamento(item, a.tipo === 'pagar' ? 'saida' : 'entrada');
      const { id, valor, valor_pago, valor_em_aberto, status, data_vencimento, data_competencia, categoria } = l;
      return { id, valor, valor_pago, valor_em_aberto, status, data_vencimento, data_competencia, categoria };
    });
    return { ...base, periodo, tipo: a.tipo, integridade: dados.integridade, totais: dados.totais, itens: items, itens_totais: dados.itens.length, proximo_offset: a.offset + items.length < dados.itens.length ? a.offset + items.length : null };
  }
  if (name === 'consultar_dre_gerencial') {
    if (env.MCP_DRE_ENABLED !== 'true' || !['master', 'analista'].includes(identity.papel)) throw new Error('dre_restrita');
    const [estrutura, pagar, receber] = await Promise.all([buscarEstruturaDre(token, leitura), buscarContasAPagar(token, periodo, leitura), buscarContasAReceber(token, periodo, leitura)]);
    const valores = new Map();
    for (const [dados, sinal] of [[pagar, -1], [receber, 1]]) for (const item of dados.itens) {
      const cat = item.categorias?.[0]?.id;
      if (cat) valores.set(cat, (valores.get(cat) ?? 0) + sinal * item.pago);
    }
    return { ...base, periodo, homologacao_contabil: false, ...montarDre(estrutura, valores) };
  }
  if (name === "consultar_resumo_mensal") {
    const r = await computarMes(env.DB, token, cliente.id, a.mes);
    return { ...base, periodo, base_temporal: "vencimento", receitas_pagas: r.receitas, despesas_classificadas_pagas: r.despesas,
      resultado_gerencial: r.receitas - r.despesas, recebiveis_vencidos_na_consulta: r.vencidas,
      receber_aberto: r.receberAberto, pagar_aberto: r.pagarAberto };
  }
  const [pagar, receber, cats, overrides, maesD, maesR] = await Promise.all([
    buscarContasAPagar(token, periodo, leitura), buscarContasAReceber(token, periodo, leitura), buscarCategorias(token, leitura),
    listarOverridesDespesa(env.DB, cliente.id), listarMaesPorCategoria(env.DB, cliente.id), listarMaesPorCategoriaReceita(env.DB, cliente.id),
  ]);
  const receitas = receber.itens.map(i => {
    const r = normalizarLancamento(i, "entrada");
    return { ...r, mae: maesR.get(r.categoria_id)?.mae_nome ?? null };
  });
  const despesas = classificarDespesas(pagar.itens.map(i => normalizarLancamento(i, "saida")), idsDeDespesa(cats.itens, overrides), maesD);
  return { ...base, periodo, base_temporal: "vencimento", receitas_por_categoria: aggregate(receitas, "categoria"), despesas_por_categoria: aggregate(despesas, "subcategoria") };
}
