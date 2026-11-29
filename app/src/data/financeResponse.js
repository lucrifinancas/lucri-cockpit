/** Valida o contrato antes de usar totais, inclusive contra backend desatualizado. */
export function validateFinanceResponse(data, range, kind) {
  const p = data?.periodo;
  if (data?.integridade?.estado !== 'completa' || !p || p.de !== range.start || p.ate !== range.end || p.base_temporal !== 'vencimento' || p.fuso !== 'America/Sao_Paulo' || p.inclusivo !== true) {
    throw new Error('Não foi possível confirmar a integridade e o período dos dados. Tente novamente ou atualize a página.');
  }
  const totalsValid = (t) => Number.isFinite(t?.todos) && Number.isFinite(t?.pago?.valor) && Number.isFinite(t?.vencido?.valor);
  if (kind === 'home') {
    if (!totalsValid(data.contas_a_pagar) || !totalsValid(data.contas_a_receber) || !Number.isFinite(data.saldo_total) || !Array.isArray(data.contas_bancarias) || data.contas_bancarias.some(c => !Number.isFinite(c.saldo))) throw new Error('Os totais recebidos são inválidos. Tente novamente.');
  } else {
    if (!Array.isArray(data.lancamentos) || data.lancamentos.some(l => !['valor', 'valor_pago', 'valor_em_aberto'].every(key => Number.isFinite(l?.[key])))) throw new Error('A lista de lançamentos recebida é inválida. Tente novamente.');
    if (kind === 'despesas' ? !Number.isFinite(data.total_pago) : !totalsValid(data.totais)) throw new Error('Os totais recebidos são inválidos. Tente novamente.');
  }
  return data;
}

/** Diferencia despesa anterior indisponível de uma lista completa com zero. */
export function previousExpenseTotal(items) {
  return Array.isArray(items) ? items.reduce((sum, item) => sum + item.valor, 0) : null;
}

/** Diagnóstico descritivo em centavos; nunca altera ou escala o valor dos itens. */
export function reconciliation(items, aggregate, { complete = true, comparable = true } = {}) {
  if (!complete || !comparable || !Array.isArray(items) || !Number.isFinite(aggregate) || items.some(i => !Number.isFinite(i.valor))) return { state: 'indisponivel', total: null, difference: null };
  const total = items.reduce((sum, item) => sum + item.valor, 0);
  const difference = Math.round((aggregate - total) * 100) / 100 || 0;
  return { state: difference === 0 ? 'consistente' : 'divergente', total, difference };
}
