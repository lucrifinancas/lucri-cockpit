const DAY_MS = 86400000;

/** Hoje em São Paulo, independente do fuso configurado no navegador. */
export function todayISO(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const value = (type) => parts.find((part) => part.type === type).value;
  return `${value('year')}-${value('month')}-${value('day')}`;
}

// UTC é usado apenas para aritmética de datas civis, sem hora local/DST.
export function addDays(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Par civil do mês inteiro, incluindo fevereiro bissexto. */
export function monthRange(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !validCivilDate(`${month}-01`)) return { start: null, end: null };
  const [year, number] = month.split('-').map(Number);
  return { start: `${month}-01`, end: new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10) };
}

export function resolveRange(preset, custom, month, now = new Date()) {
  const today = todayISO(now);
  if (['7d', '14d', '30d'].includes(preset)) {
    return { start: addDays(today, -(Number.parseInt(preset, 10) - 1)), end: today };
  }
  if (preset === 'mes') return { start: `${today.slice(0, 7)}-01`, end: today };
  if (preset === 'mes-especifico') return monthRange(month || today.slice(0, 7));
  if (preset === 'custom') return custom;
  return { start: null, end: null };
}

/** Intervalo anterior adjacente, com a mesma quantidade de datas civis. */
export function previousRange({ start, end }) {
  if (rangeProblem({ start, end })) return null;
  const days = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY_MS) + 1;
  return { start: addDays(start, -days), end: addDays(start, -1) };
}

/** Exibe datas civis sem deslocá-las pelo fuso do navegador. */
export function formatRange({ start, end }) {
  if (!start || !end) return 'Escolha um período';
  const br = (date) => date.split('-').reverse().join('/');
  return `${br(start)} – ${br(end)}`;
}

/** Data civil real, sem coerção de mês/dia inválidos. */
export function validCivilDate(value) {
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(value) && Number(value.slice(0, 4)) >= 1000 &&
    Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

/** Mensagem de validação; null significa até 365 dias civis inclusivos. */
export function rangeProblem(range) {
  if (!validCivilDate(range?.start) || !validCivilDate(range?.end) || range.start > range.end) return 'Escolha início e fim válidos, em ordem.';
  return (Date.parse(`${range.end}T00:00:00Z`) - Date.parse(`${range.start}T00:00:00Z`)) / DAY_MS + 1 > 365 ? 'Escolha um período de até 365 dias.' : null;
}

/** Formata instantes ISO ou timestamps SQLite UTC, sem presumir fuso do ERP. */
export function formatBusinessTimestamp(value, options = { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) {
  if (!value) return '';
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value) ? value.replace(' ', 'T') + 'Z' : value;
  if (!/(Z|[+-]\d{2}:\d{2})$/.test(iso)) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('pt-BR', { ...options, timeZone: 'America/Sao_Paulo' });
}
