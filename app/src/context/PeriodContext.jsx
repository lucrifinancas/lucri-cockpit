import { todayISO, resolveRange, rangeProblem } from "../data/period";
import { PERIOD_STORAGE_KEY, readPeriodPreference } from '../data/periodPreference';
import { createContext, useContext, useEffect, useMemo, useState } from "react";

// Seletor de período — versão funcional simplificada do padrão já usado no
// dashboard de redes sociais (4.DASHBOARD/2.0/period.js): presets + intervalo
// customizado, estado persistente. Intervalo customizado e "mês específico"
// usam DateRangePicker/MonthPicker (mesmo desenho do calendário do
// dashboard social), não os <input type="date"/"month"> nativos.

export const PRESETS = [
  { id: "7d", label: "Últimos 7 dias" },
  { id: "14d", label: "Últimos 14 dias" },
  { id: "30d", label: "Últimos 30 dias" },
  { id: "mes", label: "Este mês" },
  { id: "mes-especifico", label: "Mês específico" },
  { id: "custom", label: "Personalizado" },
];

function currentMonthValue() {
  return todayISO().slice(0, 7);
}

const PeriodContext = createContext(null);

/** Mantém sempre um intervalo válido; storage inválido não derruba a sessão. */
export function PeriodProvider({ children }) {
  const [initial] = useState(() => readPeriodPreference());
  const [state, setState] = useState(initial.state);
  const [notice, setNotice] = useState(initial.notice);

  useEffect(() => {
    try { localStorage.setItem(PERIOD_STORAGE_KEY, JSON.stringify(state)); }
    catch { setNotice('O período funciona nesta sessão, mas não foi possível salvá-lo neste navegador.'); }
  }, [state]);

  const range = useMemo(() => resolveRange(state.preset, state.custom, state.month), [state]);

  /** Ao entrar em Personalizado, parte do intervalo atual até aplicar outro. */
  function setPreset(preset) {
    if (!PRESETS.some(p => p.id === preset)) return;
    setNotice(null);
    setState((prev) => ({ ...prev, preset, custom: preset === 'custom' && rangeProblem(prev.custom) ? range : prev.custom }));
  }

  /** Não dispara consulta truncada ou inválida; preserva a seleção anterior. */
  function setCustomRange(custom) {
    const problem = rangeProblem(custom);
    if (problem) { setNotice(`${problem} O período anterior foi mantido.`); return; }
    setNotice(null);
    setState((prev) => ({ ...prev, preset: "custom", custom }));
  }

  /** Só aceita mês real que possa ser convertido em par explícito. */
  function setMonth(month) {
    if (rangeProblem(resolveRange('mes-especifico', null, month))) return;
    setNotice(null);
    setState((prev) => ({ ...prev, preset: "mes-especifico", month }));
  }

  const value = {
      preset: state.preset,
      custom: state.custom,
      month: state.month ?? currentMonthValue(),
      range,
      notice,
      setPreset,
      setCustomRange,
      setMonth,
  };

  return <PeriodContext.Provider value={value}>{children}</PeriodContext.Provider>;
}

export function usePeriod() {
  const ctx = useContext(PeriodContext);
  if (!ctx) throw new Error("usePeriod precisa estar dentro de PeriodProvider");
  return ctx;
}
