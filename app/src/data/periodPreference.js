import { todayISO, rangeProblem } from './period.js';

/** Chave existente, sem apagar outras preferências ou identidades. */
export const PERIOD_STORAGE_KEY = 'lucri-dash.period';
/** Presets suportados; Todos não pode representar silenciosamente um mês. */
export const PERIOD_PRESETS = ['7d', '14d', '30d', 'mes', 'mes-especifico', 'custom'];

/** Estado inicial explícito; só guarda datas civis e nunca dados financeiros. */
export function defaultPeriod() {
  return { preset: 'mes', custom: { start: null, end: null }, month: todayISO().slice(0, 7) };
}

/** Lê defensivamente storage, incluindo falha ao obter o próprio objeto. */
export function readPeriodPreference(getStorage = () => localStorage) {
  const fallback = defaultPeriod();
  try {
    const raw = getStorage().getItem(PERIOD_STORAGE_KEY);
    if (!raw) return { state: fallback, notice: null };
    const saved = JSON.parse(raw);
    if (saved?.preset === 'todos') return { state: fallback, notice: 'Todos os dados está temporariamente indisponível. Selecionamos Este mês; você pode escolher outro período.' };
    if (!saved || Array.isArray(saved) || !PERIOD_PRESETS.includes(saved.preset) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(saved.month) || Number(saved.month.slice(0, 4)) < 1000 || (saved.preset === 'custom' && rangeProblem(saved.custom))) throw new Error('Preferência inválida');
    return { state: { preset: saved.preset, month: saved.month, custom: rangeProblem(saved.custom) ? fallback.custom : { start: saved.custom.start, end: saved.custom.end } }, notice: null };
  } catch { return { state: fallback, notice: 'Não foi possível recuperar o período salvo. Selecionamos Este mês; confira o intervalo antes de consultar.' }; }
}
