import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "../api/client";
import { useActiveClient } from "../context/ClientContext";
import { usePeriod } from "../context/PeriodContext";
import { previousRange } from "../data/period";
import { validateFinanceResponse } from "../data/financeResponse";

/** Serializa o par civil explícito validado pelo seletor. */
function buildQuery(range) {
  const params = new URLSearchParams();
  if (range.start) params.set("de", range.start);
  if (range.end) params.set("ate", range.end);
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

const emptyState = { home: null, entradas: null, saidas: null, despesas: [], previousHome: null, previousEntradas: null, previousSaidas: null, previousDespesas: null, comparisonLoading: true, loading: true, error: null, errorId: null };

/** Consulta títulos por vencimento; falha anterior nunca é lista financeira vazia.
 * Não equivale a liquidações por data de pagamento (AUD-02 segue pendente).
 */
export function useFinanceData() {
  const { activeClientId } = useActiveClient();
  const { range } = usePeriod();
  const { start, end } = range;
  const [state, setState] = useState(emptyState);

  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const requestKey = JSON.stringify([activeClientId, start, end, attempt]);

  useEffect(() => {
    if (!activeClientId) return;
    let cancelled = false;
    const controller = new AbortController();
    const read = (source, query, selected) => apiFetch(`/api/clientes/${activeClientId}/${source}${query}`, { signal: controller.signal }).then(data => validateFinanceResponse(data, selected, source));
    setState({ ...emptyState, requestKey });

    const requestedRange = { start, end };
    const qs = buildQuery(requestedRange);
    const prevRange = start && end ? previousRange(requestedRange) : null;
    const prevQs = prevRange ? buildQuery(prevRange) : null;

    // 1) Dados do período atual: é o que a tela precisa pra aparecer, então
    // não espera o período anterior (que só alimenta o delta dos cards).
    Promise.all([
      read("home", qs, requestedRange),
      read("entradas", qs, requestedRange),
      read("saidas", qs, requestedRange),
      read("despesas", qs, requestedRange),
    ])
      .then(([home, entradas, saidas, despesas]) => {
        if (cancelled) return;
        // Valores pagos acumulados dos títulos selecionados por vencimento:
        // `valor` vira `valor_pago`, pra sumValores/groupByCategoria (que
        // somam `.valor`) já saírem certos sem reescrever esses utilitários.
        const despesasLancamentos = (despesas?.lancamentos ?? []).map((l) => ({ ...l, valor_titulo: l.valor, valor: l.valor_pago }));
        setState((prev) => ({ ...prev, home, entradas, saidas, despesas: despesasLancamentos, loading: false, error: null }));

        // 2) Período anterior, em segundo plano: os deltas entram quando
        // chegarem, sem segurar a tela. Falha aqui só some com o delta.
        if (!prevQs) { setState(prev => ({ ...prev, comparisonLoading: false })); return; }
        Promise.all([
          read("home", prevQs, prevRange).catch(() => null),
          read("entradas", prevQs, prevRange).catch(() => null),
          read("saidas", prevQs, prevRange).catch(() => null),
          read("despesas", prevQs, prevRange).catch(() => null),
        ]).then(([previousHome, previousEntradas, previousSaidas, previousDespesasResp]) => {
          if (cancelled) return;
          const previousDespesas = previousDespesasResp ? previousDespesasResp.lancamentos.map((l) => ({ ...l, valor_titulo: l.valor, valor: l.valor_pago })) : null;
          setState((prev) => ({ ...prev, previousHome, previousEntradas, previousSaidas, previousDespesas, comparisonLoading: false }));
        });
      })
      .catch((err) => {
        if (!cancelled) setState({ ...emptyState, loading: false, error: err.message, errorId: err.requestId ?? null, requestKey });
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [activeClientId, start, end, requestKey]);

  // Invalida os dados já no render da troca, antes de o efeito iniciar.
  const current = state.requestKey === requestKey ? state : emptyState;
  return { ...current, range, retry, awaitingClient: !activeClientId };
}
