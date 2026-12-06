import { previousExpenseTotal, reconciliation } from '../data/financeResponse';
import { categoryLabel } from "../data/labels";
import HistoryState from "../components/home/HistoryState";
import { todayISO, previousRange, formatRange } from "../data/period";
import { useMemo, useState } from "react";
import { useAuth } from "../auth/AuthContext";
import { Link } from "react-router-dom";
import {
  ArrowCircleDown,
  ArrowCircleUp,
  CaretRight,
  ChartBar,
  ChartPieSlice,
  HandCoins,
  Percent,
  TrendDown,
  TrendUp,
  Wallet,
} from "@phosphor-icons/react";
import { useFinanceData } from "../hooks/useFinanceData";
import { useHistoricoMensal } from "../hooks/useHistoricoMensal";
import {
  sumValores,
  groupByCategoria,
  CATEGORY_PALETTE,
  DESPESA_PALETTE,
  computeDelta,
} from "../data/mockFinance";
import { useActiveClient } from "../context/ClientContext";
import { useHomeCardPrefs } from "../hooks/useHomeCardPrefs";
import StatCard from "../components/StatCard";
import EntradasSummaryTable from "../components/EntradasSummaryTable";
import HistoryBarChart from "../components/charts/HistoryBarChart";
import ComparisonBarChart from "../components/charts/ComparisonBarChart";
import ProportionDonut from "../components/charts/ProportionDonut";
import HorizontalBarChart from "../components/charts/HorizontalBarChart";
import ProgressBar from "../components/charts/ProgressBar";
import EmptyMetricState from "../components/home/EmptyMetricState";
import "../styles/page.css";
import "./HomePage.css";

const fmtBRL = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

// Top N categorias de uma lista `{categoria, valor}[]` já ordenada, com o
// resto agrupado em "Outros" — usado tanto pra receitas quanto despesas
// (as duas já são dado real, ver API-CONTRACT.md). N real nunca passa do
// tamanho da paleta: com mais categorias que cores, repetir cor faria duas
// categorias diferentes parecerem a mesma (ver skill de dataviz) — melhor
// dobrar o excedente em "Outros" um pouco mais cedo.
function topCategorias(porCategoria, n = 10, palette = CATEGORY_PALETTE) {
  const limite = Math.min(n, palette.length);
  const top = porCategoria.slice(0, limite);
  const resto = porCategoria.slice(limite);
  const restoValor = sumValores(resto.map((d) => ({ valor: d.valor })));
  return [
    ...top.map((d, i) => ({
      categoria: d.categoria,
      valor: d.valor,
      color: palette[i % palette.length],
    })),
    ...(resto.length
      ? [
          {
            categoria: "Outros",
            valor: restoValor,
            color: "var(--text-secondary)",
          },
        ]
      : []),
  ];
}

// Rótulo do período escolhido no topo, pros cabeçalhos dos cards.
const MESES = [
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
];
/** Rótulo de calendário civil; nunca converte vencimento em instante. */
function rotuloPeriodo({ start, end }) {
  if (!start || !end) return "Todos os dados";
  const [ai, mi, di] = start.split("-").map(Number);
  const [af, mf, df] = end.split("-").map(Number);
  const ultimoDia = new Date(Date.UTC(af, mf, 0)).getUTCDate();
  if (
    ai === af &&
    mi === mf &&
    di === 1 &&
    (df === ultimoDia || end >= todayISO())
  ) {
    const m = MESES[mi - 1];
    return `${m[0].toUpperCase()}${m.slice(1)} de ${ai}${end === todayISO() && df !== ultimoDia ? " · Até agora" : ""}`;
  }
  const br = (d, m, a) =>
    `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${a}`;
  return `${br(di, mi, ai)} – ${br(df, mf, af)}`;
}

// Delta do Resultado: a base pode ser negativa (prejuízo), então divide pelo
// valor absoluto — computeDelta dividiria por negativo e inverteria o sinal.
function deltaResultado(atual, anterior) {
  if (!anterior) return null;
  const pct = ((atual - anterior) / Math.abs(anterior)) * 100;
  return { pct, direction: pct >= 0 ? "up" : "down" };
}

// Faixas de atraso (Ageing) pra contas a receber vencidas — padrão de
// dashboards financeiros (ex: Apex Finance Receivables), ver
// [[referencias-ui-dashboard-lucri]]. Referência é "hoje", não o período
// selecionado: é sobre o quão atrasado está CADA título agora, não quando
// ele venceu dentro da janela escolhida.
const AGEING_BUCKETS = [
  { label: "0-30 dias", max: 30 },
  { label: "31-60 dias", max: 60 },
  { label: "61-90 dias", max: 90 },
  { label: "90+ dias", max: Infinity },
];

/** Idade em dias civis de São Paulo, sem diferenças de hora ou DST. */
function buildAgeing(lancamentos) {
  const hoje = Date.parse(`${todayISO()}T00:00:00Z`);
  const buckets = AGEING_BUCKETS.map((b) => ({ ...b, valor: 0 }));
  for (const l of lancamentos) {
    if (l.status !== "ATRASADO" || !l.valor_em_aberto) continue;
    const diasAtraso = Math.max(
      0,
      Math.floor((hoje - Date.parse(`${l.data_vencimento}T00:00:00Z`)) / 86400000),
    );
    const bucket =
      buckets.find((b) => diasAtraso <= b.max) ?? buckets[buckets.length - 1];
    bucket.valor += l.valor_em_aberto;
  }
  return buckets
    .filter((b) => b.valor > 0)
    .map((b, i) => ({
      categoria: b.label,
      valor: b.valor,
      color: DESPESA_PALETTE[i],
    }));
}

/** Visão por vencimento, com categorias brutas e avisos de origem explícitos. */
export default function HomePage() {
  const [analise, setAnalise] = useState("receitas");
  const { user } = useAuth();
  const {
    home,
    entradas,
    despesas,
    previousHome,
    previousEntradas,
    previousDespesas,
    comparisonLoading,
    loading,
    error,
    retry,
    range,
  } = useFinanceData();
  const comparisonRange = previousRange(range);
  const comparisonLabel = comparisonRange ? formatRange(comparisonRange) : undefined;
  const { data: historico, loading: historyLoading, error: historyError, retry: retryHistory } = useHistoricoMensal();
  const { activeClientId } = useActiveClient();
  const { isVisible } = useHomeCardPrefs(activeClientId);
  // Hora em que estes dados chegaram do Conta Azul (pelo backend) — muda a
  // cada nova busca (troca de período/cliente), não a cada renderização.
  const carregadoEm = useMemo(
    () =>
      home
        ? new Date().toLocaleTimeString("pt-BR", {
            timeZone: "America/Sao_Paulo",
            hour: "2-digit",
            minute: "2-digit",
          })
        : null,
    [home],
  );

  if (loading) {
    return (
      <div className="page">
        <h1 className="page-title">Visão geral</h1>
        <div className="skeleton-row">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="skeleton-card" />
          ))}
        </div>
      </div>
    );
  }

  if (error || !home) {
    const nuncaConectou = error === "Cliente ainda não conectou o Conta Azul.";
    const desconectou = error === "conta_azul_desconectada";
    const precisaReconectar = nuncaConectou || desconectou;
    return (
      <div className="page">
        <h1 className="page-title">Visão geral</h1>
        <p className="pending-notice">
          {nuncaConectou && "Esse cliente ainda não conectou o Conta Azul."}
          {desconectou &&
            "A conexão desse cliente com o Conta Azul caiu — precisa reconectar."}
          {!precisaReconectar &&
            `Não deu pra carregar os dados: ${error ?? "erro desconhecido"}.`}
          {precisaReconectar && user?.papel === "master" && (
            <span className="pending-notice-actions">
              <Link to="/ajustes?secao=integracoes" className="pending-notice-link">
                Conectar em Ajustes →
              </Link>
            </span>
          )}
          {precisaReconectar && user?.papel !== "master" && (
            <span className="pending-notice-actions">Solicite à equipe Lucri a conexão com o Conta Azul.</span>
          )}
        </p>
        {!precisaReconectar && <button type="button" onClick={retry}>Tentar novamente</button>}
      </div>
    );
  }

  // Base mantida: valores pagos dos títulos com vencimento no intervalo.
  // Não afirmar data de liquidação sem a homologação específica de AUD-02.
  const totalEntradas = entradas?.totais?.pago?.valor ?? 0;
  const totalDespesas = sumValores(despesas);
  const resultado = totalEntradas - totalDespesas;

  // Contas a receber/pagar do período (totais agregados da /home).
  const contasAReceber = home.contas_a_receber;
  const contasAPagar = home.contas_a_pagar;
  // "Contas vencidas" = só o que JÁ venceu e não foi recebido (decisão do
  // usuário, 14/10/2026 — antes somava todo o em aberto, inclusive a vencer).
  const contasVencidas = contasAReceber.vencido.valor;
  const inadimplenciaPct =
    contasAReceber.todos > 0
      ? (contasVencidas / contasAReceber.todos) * 100
      : 0;

  // Delta "vs. período anterior" — só quando o hook trouxe o período
  // anterior comparável (null no preset "Todos os dados"). Saldo (foto de
  // agora) e Inadimplência (já é %) ficam sem delta.
  const prevEntradas = previousEntradas
    ? previousEntradas.totais.pago.valor
    : null;
  const prevDespesas = previousExpenseTotal(previousDespesas);
  const deltaEntradas = previousEntradas
    ? computeDelta(totalEntradas, prevEntradas)
    : null;
  const deltaDespesas = prevDespesas !== null
    ? computeDelta(totalDespesas, prevDespesas)
    : null;
  const deltaRes = previousEntradas && prevDespesas !== null
    ? deltaResultado(resultado, prevEntradas - prevDespesas)
    : null;
  const deltaVencidas = previousHome
    ? computeDelta(contasVencidas, previousHome.contas_a_receber.vencido.valor)
    : null;
  // Inadimplência já é %: variação em pontos percentuais (p.p.), não "% de %".
  const prevInad =
    previousHome && previousHome.contas_a_receber.todos > 0
      ? (previousHome.contas_a_receber.vencido.valor /
          previousHome.contas_a_receber.todos) *
        100
      : previousHome
        ? 0
        : null;
  const deltaInad =
    prevInad != null
      ? {
          pct: inadimplenciaPct - prevInad,
          direction: inadimplenciaPct - prevInad >= 0 ? "up" : "down",
          unit: "p.p.",
        }
      : null;

  const comparisonStatus = (available) => comparisonLoading ? 'Comparação carregando…' : available ? 'Sem base percentual no período anterior' : 'Comparação indisponível';
  const ageingChart = buildAgeing(entradas?.lancamentos ?? []);

  // Saldo em conta: foto de agora (não depende do período selecionado),
  // soma de todas as contas bancárias ativas do cliente no Conta Azul.
  const saldoTotal = home.saldo_total ?? 0;
  const saldoPorConta = (home.contas_bancarias ?? []).map((conta) => ({
    label: conta.banco,
    value: conta.saldo,
  }));

  // Receitas por categoria: dado real (`categoria` do lançamento, ver
  // API-CONTRACT.md /entradas) — substitui a antiga divisão recorrente/
  // pontual/outro, que era inventada no mock e não existe na API real.
  // Pago acumulado dos títulos selecionados por vencimento, sem afirmar
  // data de liquidação. A soma por categoria permanece bruta.
  // Agrupa pela categoria master escolhida em Ajustes → Categorias de
  // Receita (`mae_exibicao`, "Sem mãe" se ainda não classificada); ao abrir,
  // as categorias originais do Conta Azul. Sem `mae_exibicao` (backend
  // antigo) cai na categoria original, igual era antes.
  const receitasLanc = (entradas?.lancamentos ?? []).map((l) => ({
    ...l,
    valor: l.valor_pago,
    subcategoria: l.categoria,
    categoria: l.mae_exibicao ?? l.categoria,
  }));
  const receitasPorCategoria = groupByCategoria(receitasLanc);
  const receitasChart = topCategorias(receitasPorCategoria);
  const conciliacaoReceitas = reconciliation(receitasLanc, totalEntradas);
  const somaBrutaReceitas = conciliacaoReceitas.total;
  const receitasPorMae = new Map();
  for (const l of receitasLanc) {
    const filhas = receitasPorMae.get(l.categoria) ?? new Map();
    const nome = l.subcategoria ?? "Sem categoria";
    filhas.set(nome, (filhas.get(nome) ?? 0) + l.valor);
    receitasPorMae.set(l.categoria, filhas);
  }
  const totalReceitasSemMae =
    sumValores(receitasLanc.filter((l) => "mae" in l && !l.mae));
  const receitasTabela = receitasChart.map((d) => ({
    label: d.categoria,
    value: d.valor,
    color: d.color,
    children: [...(receitasPorMae.get(d.categoria) ?? [])]
      .map(([label, value]) => ({ label, value }))
      .filter(
        (filho, _, todos) =>
          !(todos.length === 1 && filho.label === d.categoria),
      )
      .sort((a, b) => b.value - a.value),
  }));

  // Despesas por categoria: dado real, filtrado pelas categorias marcadas
  // em Ajustes → Categorias de Despesa (ver API-CONTRACT.md /despesas).
  const despesasPorCategoria = groupByCategoria(despesas);
  const despesasChart = topCategorias(
    despesasPorCategoria,
    10,
    DESPESA_PALETTE,
  );
  // Cada linha é uma categoria-mãe; ao abrir, as despesas dela (subcategoria).
  // "Sem mãe" reúne as despesas ainda não classificadas em Ajustes.
  const despesasPorMae = new Map();
  for (const l of despesas) {
    const filhas = despesasPorMae.get(l.categoria) ?? new Map();
    filhas.set(
      l.subcategoria ?? l.categoria,
      (filhas.get(l.subcategoria ?? l.categoria) ?? 0) + l.valor,
    );
    despesasPorMae.set(l.categoria, filhas);
  }
  const totalSemMae = sumValores(despesas.filter((l) => !l.mae));
  const despesasTabela = despesasChart.map((d) => ({
    label: d.categoria,
    value: d.valor,
    color: d.color,
    children: [...(despesasPorMae.get(d.categoria) ?? [])]
      .map(([label, value]) => ({ label, value }))
      .filter(
        (filho, _, todos) =>
          !(todos.length === 1 && filho.label === d.categoria),
      ) // sem mãe: abrir só repetiria a linha
      .sort((a, b) => b.value - a.value),
  }));

  // Home: resumos (top 5 + "Outros"); as tabelas completas ficam em "Mais detalhes".
  const receitasDonut = topCategorias(receitasPorCategoria, 4);
  const despesasDonut = topCategorias(despesasPorCategoria, 4, DESPESA_PALETTE);
  const topGastos = despesasPorCategoria
    .slice(0, 5)
    .map((d, i) => ({
      ...d,
      color: DESPESA_PALETTE[i % DESPESA_PALETTE.length],
    }));

  const periodo = rotuloPeriodo(range);
  // Histórico mensal (Receitas x Despesas, Resultado, Vencidas): 1 fetch só
  // (useHistoricoMensal), reaproveitado nos 3 gráficos abaixo.
  const monthlyHistory = historico.map((m) => ({
    month: `${m.label}/${m.mes.slice(0, 4)}`,
    receitas: m.disponivel === false ? null : m.receitas,
    despesas: m.disponivel === false ? null : m.despesas,
  }));
  const resultadoHistorico = historico.map((m) => ({
    month: `${m.label}/${m.mes.slice(0, 4)}`,
    resultado: m.disponivel === false ? null : m.resultado,
  }));
  const overdueHistory = historico.map((m) => ({
    month: `${m.label}/${m.mes.slice(0, 4)}`,
    valor: m.disponivel === false ? null : m.vencidas,
  }));
  const disponiveis = historico.filter((m) => m.disponivel !== false);
  const historyPending = historico.length > 0 && disponiveis.length === 0;
  const incompleteHistory = disponiveis.length > 0 && disponiveis.length < historico.length;
  const temHistorico = disponiveis.some((m) => m.receitas || m.despesas);
  const temVencidasHist = disponiveis.some((m) => m.vencidas);

  return (
    <div className="page home">
      <header className="home-head">
        <div>
          <h1 className="page-title">Visão geral</h1>
          <p className="home-sub">
            Saldo atual e títulos do período selecionado.
          </p>
        </div>
        {/* Só afirma o que é verdade: se a Home carregou, a conexão funcionou. */}
        <p className="home-status">
          <span className="home-status-dot" aria-hidden="true" />
          Conta Azul conectada · consultado às {carregadoEm}
        </p>
      </header>

      <p className="home-period-note"><strong>Como ler estes valores</strong><span>Base do período: vencimento dos títulos. Os valores pagos são acumulados desses títulos; não representam liquidações por data de pagamento.</span></p>
      {/* 1. O que está acontecendo agora? */}
      <div className="home-kpis">
        {isVisible("saldoConta") && (
          <StatCard
            label="Saldo em conta"
            value={saldoTotal}
            icon={Wallet}
            breakdown={saldoPorConta}
            tone={saldoTotal < 0 ? "negative" : "neutral"}
            hideDot
            context="Saldo de hoje, todas as contas"
          />
        )}
        {isVisible("resultado") && (
          <StatCard
            label="Resultado do período"
            value={resultado}
            icon={resultado < 0 ? TrendDown : TrendUp}
            comparisonLabel={comparisonLabel}
            delta={deltaRes}
            tone={resultado < 0 ? "negative" : "positive"}
            highlight
            hideDot
            comparisonStatus={comparisonStatus(previousEntradas && prevDespesas !== null)}
            context="Receitas − despesas"
          />
        )}
        {isVisible("entradas") && (
          <StatCard
            label="Receitas"
            value={totalEntradas}
            icon={ArrowCircleDown}
            comparisonLabel={comparisonLabel}
            delta={deltaEntradas}
            comparisonStatus={comparisonStatus(previousEntradas)}
            context="Pago dos títulos com vencimento no período"
          />
        )}
        {isVisible("despesas") && (
          <StatCard
            label="Despesas"
            value={totalDespesas}
            icon={ArrowCircleUp}
            comparisonLabel={comparisonLabel}
            delta={deltaDespesas}
            invertDeltaColor
            comparisonStatus={comparisonStatus(prevDespesas !== null)}
            context="Pago dos títulos com vencimento no período"
          />
        )}
        {isVisible("contasVencidas") && (
          <StatCard
            label="Contas vencidas"
            value={contasVencidas}
            icon={HandCoins}
            comparisonLabel={comparisonLabel}
            delta={deltaVencidas}
            invertDeltaColor
            tone={contasVencidas > 0 ? "negative" : "neutral"}
            hideDot
            context="A receber, já vencido"
          />
        )}
        {isVisible("inadimplencia") && (
          <StatCard
            label="Inadimplência do período"
            value={`${inadimplenciaPct.toFixed(1).replace(".", ",")}%`}
            format="count"
            tone={inadimplenciaPct > 0 ? "negative" : "neutral"}
            icon={Percent}
            comparisonLabel={comparisonLabel}
            delta={deltaInad}
            invertDeltaColor
            hideDot
            context="Vencido ÷ total a receber"
          />
        )}
      </div>

      {/* Andamento dos pagamentos e recebimentos do período. */}
      <div className="home-operational home-cap-perto">
        <section className="home-card" aria-labelledby="home-pagar">
          <header className="home-card-head">
            <h2 className="section-title" id="home-pagar">
              Contas a pagar — andamento
            </h2>
            <span className="home-card-period">{periodo}</span>
          </header>
          <ProgressBar
            pago={contasAPagar.pago.valor}
            vencido={contasAPagar.vencido.valor}
            total={contasAPagar.todos}
            color="var(--chart-caixa)"
            pagoLabel="Pago"
          />
        </section>
        <section className="home-card" aria-labelledby="home-receber">
          <header className="home-card-head">
            <h2 className="section-title" id="home-receber">
              Contas a receber — andamento
            </h2>
            <span className="home-card-period">{periodo}</span>
          </header>
          <ProgressBar
            pago={contasAReceber.pago.valor}
            vencido={contasAReceber.vencido.valor}
            total={contasAReceber.todos}
            color="var(--chart-receita)"
            pagoLabel="Recebido"
          />
        </section>
      </div>

      {/* 4. Como vem performando? (últimos 12 meses, independe do período) */}
      <div className="home-par home-cap-longe">
        <section className="home-card" aria-labelledby="home-hist">
          <header className="home-card-head">
            <h2 className="section-title" id="home-hist">
              Receitas x Despesas — Histórico mensal
            </h2>
            <span className="home-card-period">Últimos 12 meses · não acompanha filtro</span>
          </header>
          <HistoryState loading={historyLoading} error={historyError} pending={historyPending} partial={incompleteHistory} retry={retryHistory}>
            {temHistorico ? (
            <ComparisonBarChart
              data={monthlyHistory}
              series={[
                {
                  dataKey: "receitas",
                  name: "Receitas",
                  color: "var(--chart-receita)",
                },
                {
                  dataKey: "despesas",
                  name: "Despesas",
                  color: "var(--chart-despesa)",
                },
              ]}
            />
          ) : (
            <EmptyMetricState
              icon={ChartBar}
              message="Sem receitas ou despesas nos meses disponíveis."
            />
          )}
          </HistoryState>
        </section>
        <section className="home-card" aria-labelledby="home-res">
          <header className="home-card-head">
            <h2 className="section-title" id="home-res">
              Resultado histórico (lucro/prejuízo)
            </h2>
            <span className="home-card-period">Últimos 12 meses · não acompanha filtro</span>
          </header>
          <HistoryState loading={historyLoading} error={historyError} pending={historyPending} partial={incompleteHistory} retry={retryHistory}>
            {temHistorico ? (
            <HistoryBarChart
              data={resultadoHistorico}
              dataKey="resultado"
              color="var(--chart-caixa)"
              label="Resultado"
              colorBySign
            />
          ) : (
            <EmptyMetricState
              icon={ChartBar}
              message="Sem movimentação nos meses disponíveis para calcular o resultado."
            />
          )}
          </HistoryState>
        </section>
      </div>

      {/* 5. Para onde vai o dinheiro? */}
      <div className="home-par home-categories home-cap-longe">
        <section className="home-card" aria-labelledby="home-cat-rec">
          <header className="home-card-head">
            <h2 className="section-title" id="home-cat-rec">
              Principais receitas por categoria
            </h2>
            <span className="home-card-period">{periodo}</span>
          </header>
          {receitasDonut.length ? (
            <ProportionDonut
              data={receitasDonut.map((d) => ({
                name: categoryLabel(d.categoria),
                value: d.valor,
                color: d.color,
              }))}
            />
          ) : (
            <EmptyMetricState
              icon={ChartPieSlice}
              message="Nenhuma receita no período selecionado."
            />
          )}
          <div className="home-category-note">
            {conciliacaoReceitas.state === 'divergente' && <p className="pending-notice" role="status">Diferença entre a origem e os lançamentos: {conciliacaoReceitas.difference > 0 ? '+' : ''}{fmtBRL.format(conciliacaoReceitas.difference)}. Valores das categorias preservados.</p>}
            <p className="section-empty">Categorias: {fmtBRL.format(somaBrutaReceitas)} · Total informado pela origem: {fmtBRL.format(totalEntradas)}.</p>
          </div>
        </section>
        <section className="home-card" aria-labelledby="home-cat-desp">
          <header className="home-card-head">
            <h2 className="section-title" id="home-cat-desp">
              Principais despesas por categoria
            </h2>
            <span className="home-card-period">{periodo}</span>
          </header>
          {despesasDonut.length ? (
            <ProportionDonut
              data={despesasDonut.map((d) => ({
                name: categoryLabel(d.categoria),
                value: d.valor,
                color: d.color,
              }))}
            />
          ) : (
            <EmptyMetricState
              icon={ChartPieSlice}
              message="Nenhuma despesa no período (ou nenhuma categoria de despesa marcada)."
              action={user?.papel === "master" ? (
                <Link to="/ajustes?secao=categorias" className="pending-notice-link">
                  Ver categorias em Ajustes →
                </Link>
              ) : <span>Solicite à equipe Lucri a revisão das categorias.</span>}
            />
          )}
        </section>
      </div>

      {/* Ranking complementar ao detalhamento por categoria. */}
      <div className="home-cap-perto">
        <section className="home-card" aria-labelledby="home-top">
          <header className="home-card-head">
            <h2 className="section-title" id="home-top">
              Top gastos do período
            </h2>
            <span className="home-card-period">{periodo}</span>
          </header>
          {topGastos.length ? (
            <HorizontalBarChart
              data={topGastos}
              height={Math.max(180, topGastos.length * 40)}
            />
          ) : (
            <EmptyMetricState
              icon={ChartBar}
              message="Nenhum gasto no período selecionado."
            />
          )}
        </section>
      </div>

      {/* Tudo que a Home tinha antes e não está nos blocos acima — nada se perde. */}
      <details className="home-detalhes home-cap-longe">
        <summary>
          <CaretRight
            size={16}
            weight="bold"
            className="home-detalhes-caret"
            aria-hidden="true"
          />
          <span>
            <strong>Análises adicionais</strong>
            <span className="home-detalhes-sub">
              Consulte as categorias e os atrasos em detalhe
            </span>
          </span>
        </summary>
        <div className="home-detalhes-corpo">
          <div className="home-analysis-toolbar">
            <div className="home-analysis-switch" role="group" aria-label="Selecionar análise">
              {[["receitas", "Receitas"], ["despesas", "Despesas"], ["atrasos", "Atrasos"]].map(([valor, rotulo]) => (
                <button key={valor} type="button" aria-pressed={analise === valor} onClick={() => setAnalise(valor)}>{rotulo}</button>
              ))}
            </div>
            <span className="home-card-period">{analise === "atrasos" ? "Histórico e período selecionado" : periodo}</span>
          </div>
          <div className="home-analysis-content">
            <section className="page-section" hidden={analise !== "receitas"}>
              <h2 className="section-title">Receitas por categoria</h2>
              {totalReceitasSemMae > 0 && (
                <p className="pending-notice">
                  {fmtBRL.format(totalReceitasSemMae)} em receitas ainda sem categoria principal.
                  <span className="pending-notice-actions">
                    {user?.papel === "master" ? <Link to="/ajustes?secao=categorias" className="pending-notice-link">
                      Classificar em Ajustes →
                    </Link> : "Solicite a classificação à equipe Lucri."}
                  </span>
                </p>
              )}
              <EntradasSummaryTable
                rows={receitasTabela}
                total={somaBrutaReceitas}
                totalLabel="Total dos lançamentos"
              />
            </section>
            <section className="page-section" hidden={analise !== "despesas"}>
              <h2 className="section-title">Despesas por categoria</h2>
              {totalSemMae > 0 && (
                <p className="pending-notice">
                  {fmtBRL.format(totalSemMae)} em despesas ainda sem categoria principal.
                  <span className="pending-notice-actions">
                    {user?.papel === "master" ? <Link to="/ajustes?secao=categorias" className="pending-notice-link">
                      Classificar em Ajustes →
                    </Link> : "Solicite a classificação à equipe Lucri."}
                  </span>
                </p>
              )}
              <EntradasSummaryTable
                rows={despesasTabela}
                total={totalDespesas}
              />
            </section>
          </div>

          <section className="page-section" hidden={analise !== "atrasos"}>
            <header className="home-card-head"><h2 className="section-title">Contas a receber vencidas por mês</h2><span className="home-card-period">Últimos 12 meses · não acompanha filtro</span></header>
            <HistoryState loading={historyLoading} error={historyError} pending={historyPending} partial={incompleteHistory} retry={retryHistory}>
            {temVencidasHist ? (
              <HistoryBarChart
                data={overdueHistory}
                dataKey="valor"
                color="var(--chart-despesa)"
                label="Vencidas"
              />
            ) : (
              <p className="section-empty">
                Nenhuma conta a receber vencida nos meses disponíveis.
              </p>
            )}
          </HistoryState>
          </section>

          <section className="page-section" hidden={analise !== "atrasos"}>
            <header className="home-card-head"><h2 className="section-title">Inadimplência por faixa de atraso</h2><span className="home-card-period">{periodo}</span></header>
            {ageingChart.length > 0 ? (
              <HorizontalBarChart
                data={ageingChart}
                height={Math.max(160, ageingChart.length * 48)}
              />
            ) : (
              <p className="section-empty">
                Nenhuma conta vencida no período selecionado.
              </p>
            )}
          </section>
        </div>
      </details>
    </div>
  );
}
