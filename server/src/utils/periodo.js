/** Erro de contrato temporal, seguro para retornar sem parâmetros brutos. */
export class PeriodoInvalidoError extends Error {
  /** Distingue entrada inválida de intervalo excedido/não suportado. */
  constructor(codigo = 'PERIODO_INVALIDO', status = 400) {
    super(codigo === 'PERIODO_EXCEDE_LIMITE' ? 'Escolha um período de até 365 dias.' : codigo === 'PERIODO_INTEGRAL_NAO_SUPORTADO' ? 'A consulta de todos os dados está indisponível. Escolha um período.' : 'Informe início e fim válidos, em ordem, no formato AAAA-MM-DD.');
    this.codigo = codigo;
    this.status = status;
  }
}

/** Valida calendário real, sem normalizar 30 de fevereiro para outro mês. */
export function dataCivilValida(value) {
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(value) && Number(value.slice(0, 4)) >= 1000 &&
    Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

/** Dia de negócio em São Paulo; epoch e datas civis não usam offset fixo. */
export function hojeSaoPaulo(agora = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(agora);
  const part = (type) => parts.find(p => p.type === type).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** Exige par explícito após autorização; até 365 dias, base por vencimento. */
export function resolverPeriodo(c) {
  if (c.req.query('escopo') === 'todos') throw new PeriodoInvalidoError('PERIODO_INTEGRAL_NAO_SUPORTADO', 422);
  const de = c.req.query('de'), ate = c.req.query('ate');
  if (!dataCivilValida(de) || !dataCivilValida(ate) || de > ate) throw new PeriodoInvalidoError();
  if ((Date.parse(`${ate}T00:00:00Z`) - Date.parse(`${de}T00:00:00Z`)) / 86400000 + 1 > 365) throw new PeriodoInvalidoError('PERIODO_EXCEDE_LIMITE', 422);
  return { de, ate, fuso: 'America/Sao_Paulo', inclusivo: true, base_temporal: 'vencimento' };
}
