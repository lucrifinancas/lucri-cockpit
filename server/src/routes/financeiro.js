import { Hono } from "hono";
import { exigirLeituraCliente, exigirRelatorioInterno } from "../auth/guard.js";
import { obterAccessTokenValido } from "../contaazul/tokenManager.js";
import { resolverPeriodo, hojeSaoPaulo } from "../utils/periodo.js";
import {
  criarOrcamentoLeitura,
  buscarContasAPagar,
  buscarContasAReceber,
  buscarEstruturaDre,
  buscarCategorias,
  buscarContasBancarias,
  buscarSaldoConta,
} from "../contaazul/api.js";
import { normalizarLancamento } from "../contaazul/normalizar.js";
import { montarDre } from "../contaazul/dre.js";
import { listarOverridesDespesa, listarMaesPorCategoria } from "../db/categoriaDespesa.js";
import { classificarDespesas, idsDeDespesa, SEM_MAE } from "../utils/despesas.js";
import { listarMaesPorCategoriaReceita } from "../db/categoriaReceita.js";
import { ultimosMeses, mesesJanelaBalanco } from "../contaazul/historico.js";
import { listarHistoricoMensal, somarAbertoNaJanela } from "../db/historicoMensal.js";

export const financeiroRoutes = new Hono();

financeiroRoutes.get("/:clienteId/entradas", exigirLeituraCliente(), async (c) => {
  const clienteId = Number(c.req.param("clienteId"));
  const periodo = resolverPeriodo(c);
  const { de, ate } = periodo;
  const leitura = criarOrcamentoLeitura();

  const accessToken = await obterAccessTokenValido(c.env.DB, c.env, clienteId);
  if (!accessToken) {
    return c.json({ erro: "Cliente ainda não conectou o Conta Azul." }, 404);
  }

  const [dados, maePorCategoria] = await Promise.all([
    buscarContasAReceber(accessToken, { de, ate }, leitura),
    listarMaesPorCategoriaReceita(c.env.DB, clienteId),
  ]);

  // Mãe escolhida em Ajustes → Categorias de Receita. Diferente de /despesas,
  // `categoria` continua sendo a original (quem já lia /entradas não muda);
  // a mãe vem à parte em `mae` (nula = ainda sem mãe) e `mae_exibicao`.
  return c.json({
    periodo,
    integridade: dados.integridade,
    totais: dados.totais,
    lancamentos: dados.itens.map((item) => {
      const lancamento = normalizarLancamento(item, "entrada");
      const mae = maePorCategoria.get(lancamento.categoria_id)?.mae_nome ?? null;
      return { ...lancamento, mae, mae_exibicao: mae ?? SEM_MAE };
    }),
  });
});

financeiroRoutes.get("/:clienteId/saidas", exigirLeituraCliente(), async (c) => {
  const clienteId = Number(c.req.param("clienteId"));
  const periodo = resolverPeriodo(c);
  const { de, ate } = periodo;
  const leitura = criarOrcamentoLeitura();

  const accessToken = await obterAccessTokenValido(c.env.DB, c.env, clienteId);
  if (!accessToken) {
    return c.json({ erro: "Cliente ainda não conectou o Conta Azul." }, 404);
  }

  const [dados, maePorCategoria] = await Promise.all([
    buscarContasAPagar(accessToken, { de, ate }, leitura),
    listarMaesPorCategoria(c.env.DB, clienteId),
  ]);

  // Mesma mãe de Ajustes → Categorias de Despesa (pro filtro "Categoria mãe"
  // de Contas a pagar, 07/10). `categoria` continua a original; saída sem
  // mãe (ex: transferência) vem com `mae` nula e `mae_exibicao` "Sem mãe".
  return c.json({
    periodo,
    integridade: dados.integridade,
    totais: dados.totais,
    lancamentos: dados.itens.map((item) => {
      const lancamento = normalizarLancamento(item, "saida");
      const mae = maePorCategoria.get(lancamento.categoria_id)?.mae_nome ?? null;
      return { ...lancamento, mae, mae_exibicao: mae ?? SEM_MAE };
    }),
  });
});

financeiroRoutes.get("/:clienteId/despesas", exigirLeituraCliente(), async (c) => {
  const clienteId = Number(c.req.param("clienteId"));
  const periodo = resolverPeriodo(c);
  const { de, ate } = periodo;
  const leitura = criarOrcamentoLeitura();

  const accessToken = await obterAccessTokenValido(c.env.DB, c.env, clienteId);
  if (!accessToken) {
    return c.json({ erro: "Cliente ainda não conectou o Conta Azul." }, 404);
  }

  const [dados, categorias, maePorCategoria, overridesDespesa] = await Promise.all([
    buscarContasAPagar(accessToken, { de, ate }, leitura),
    buscarCategorias(accessToken, leitura),
    listarMaesPorCategoria(c.env.DB, clienteId),
    listarOverridesDespesa(c.env.DB, clienteId),
  ]);

  // A categoria master é escolhida pelo master por despesa individual em
  // Ajustes (não pelo agrupamento do Conta Azul, que mistura categorias sem
  // relação entre si). Despesa ainda sem categoria master cai em "Sem mãe".

  // Toda categoria de despesa conta, agrupada pela categoria master (ex:
  // "Despesas Administrativas"), com a despesa original em `subcategoria`.
  // Sem categoria master: "Sem mãe".
  const lancamentos = classificarDespesas(
    dados.itens.map((item) => normalizarLancamento(item, "saida")),
    idsDeDespesa(categorias.itens, overridesDespesa),
    maePorCategoria
  );

  // Os `totais` do Conta Azul são de TODAS as saídas, não só das marcadas
  // como despesa — precisamos somar por conta própria a partir do filtro.
  const totalPago = lancamentos.reduce((soma, item) => soma + item.valor_pago, 0);

  return c.json({
    periodo,
    integridade: dados.integridade,
    total_pago: totalPago,
    lancamentos,
  });
});

financeiroRoutes.get("/:clienteId/caixa", exigirLeituraCliente(), async (c) => {
  const clienteId = Number(c.req.param("clienteId"));
  const periodo = resolverPeriodo(c);
  const { de, ate } = periodo;
  const leitura = criarOrcamentoLeitura();

  const accessToken = await obterAccessTokenValido(c.env.DB, c.env, clienteId);
  if (!accessToken) {
    return c.json({ erro: "Cliente ainda não conectou o Conta Azul." }, 404);
  }

  const [entradas, saidas] = await Promise.all([
    buscarContasAReceber(accessToken, { de, ate }, leitura),
    buscarContasAPagar(accessToken, { de, ate }, leitura),
  ]);

  const totalEntradasPago = entradas.totais.pago.valor;
  const totalSaidasPago = saidas.totais.pago.valor;

  return c.json({
    periodo,
    integridade: { estado: "completa" },
    entradas: entradas.totais,
    saidas: saidas.totais,
    saldo_periodo: totalEntradasPago - totalSaidasPago,
  });
});

// DRE completo, usando a estrutura oficial (grupos/subgrupos) que já vem
// configurada no Conta Azul pra esse cliente — não é uma regra nossa,
// é a árvore contábil de verdade, com cada categoria já encaixada no
// lugar certo (ver DECISOES-E-ESCOPO.md e API-CONTRACT.md).
financeiroRoutes.get("/:clienteId/dre", exigirLeituraCliente(), exigirRelatorioInterno, async (c) => {
  const clienteId = Number(c.req.param("clienteId"));
  const periodo = resolverPeriodo(c);
  const { de, ate } = periodo;
  const leitura = criarOrcamentoLeitura();

  const accessToken = await obterAccessTokenValido(c.env.DB, c.env, clienteId);
  if (!accessToken) {
    return c.json({ erro: "Cliente ainda não conectou o Conta Azul." }, 404);
  }

  const [estrutura, contasAPagar, contasAReceber] = await Promise.all([
    buscarEstruturaDre(accessToken, leitura),
    buscarContasAPagar(accessToken, { de, ate }, leitura),
    buscarContasAReceber(accessToken, { de, ate }, leitura),
  ]);

  // Cada categoria já entra com o sinal certo: contas a receber somam
  // positivo, contas a pagar somam negativo — regime de caixa (valor_pago).
  const valorPorCategoria = new Map();
  for (const item of contasAPagar.itens) {
    const l = normalizarLancamento(item, "saida");
    if (!l.categoria_id) continue;
    valorPorCategoria.set(l.categoria_id, (valorPorCategoria.get(l.categoria_id) ?? 0) - l.valor_pago);
  }
  for (const item of contasAReceber.itens) {
    const l = normalizarLancamento(item, "entrada");
    if (!l.categoria_id) continue;
    valorPorCategoria.set(l.categoria_id, (valorPorCategoria.get(l.categoria_id) ?? 0) + l.valor_pago);
  }

  const dre = montarDre(estrutura, valorPorCategoria);

  return c.json({ periodo, integridade: { estado: "completa" }, ...dre });
});

// Balanço SIMPLIFICADO (financeiro) — não é um balanço patrimonial contábil
// completo. Decisão fechada em 22/09 depois de conversa com o dev e a
// contadora: ela não usa o Balanço vindo do Conta Azul (o dela vem de outro
// sistema contábil), e a própria API não expõe saldo patrimonial (imobilizado,
// capital social, lucros acumulados) — só saldo bancário e contas a pagar/
// receber. Então aqui só dá pra montar: Ativo circulante disponível (saldo
// bancário) + realizável (a receber em aberto) vs. Passivo circulante
// (a pagar em aberto). Sem Patrimônio Líquido real (ver API-CONTRACT.md).
//
// Realizável/passivo vêm pré-computados de historico_mensal (mesmo cache do
// /historico-mensal — ver src/cron/historico.js), somando os 36 meses da
// janela (2 anos atrás, 1 ano à frente). O cálculo ao vivo original buscava
// essa janela inteira numa invocação só e estourava o limite de
// subrequisições do Worker pra cliente com bastante lançamento (23/09,
// mesmo achado do histórico) — a "foto" agora atualiza em até ~1 dia em vez
// de tempo real, igual o histórico. Só o disponível (saldo bancário) segue
// ao vivo — são poucas contas, barato de buscar toda vez.
financeiroRoutes.get("/:clienteId/balanco", exigirLeituraCliente(), exigirRelatorioInterno, async (c) => {
  const clienteId = Number(c.req.param("clienteId"));
  const leitura = criarOrcamentoLeitura();

  const accessToken = await obterAccessTokenValido(c.env.DB, c.env, clienteId);
  if (!accessToken) {
    return c.json({ erro: "Cliente ainda não conectou o Conta Azul." }, 404);
  }

  const contasBancarias = await buscarContasBancarias(accessToken, leitura);
  const contasAtivas = contasBancarias.itens.filter((conta) => conta.ativo);
  const saldos = await Promise.all(contasAtivas.map((conta) => buscarSaldoConta(accessToken, conta.id, leitura)));
  const disponivel = saldos.reduce((soma, saldo) => soma + saldo, 0);

  const { realizavel, passivo: passivoCirculante } = await somarAbertoNaJanela(
    c.env.DB,
    clienteId,
    mesesJanelaBalanco()
  );

  return c.json({
    gerado_em: hojeSaoPaulo(),
    ativo: {
      disponivel,
      realizavel,
      total: disponivel + realizavel,
    },
    passivo_circulante: passivoCirculante,
    saldo: disponivel + realizavel - passivoCirculante,
  });
});

const MESES = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro",
];

// Histórico dos últimos N meses — Receitas x Despesas, Resultado
// (lucro/prejuízo) e Contas a receber vencidas. Lê de `historico_mensal`
// (pré-computado por src/cron/historico.js), não mais ao vivo na Conta
// Azul: buscar 12 meses de contas a pagar/receber numa invocação só
// estourava o limite de subrequisições do Worker pra cliente com bastante
// lançamento (ver CHECKLIST-V1.0.md, achado de 23/09). Só os últimos 12
// meses têm cron rodando; pedir mais que isso devolve zero nos meses mais
// antigos em vez de calcular na hora.
financeiroRoutes.get("/:clienteId/historico-mensal", exigirLeituraCliente(), async (c) => {
  const clienteId = Number(c.req.param("clienteId"));
  const meses = Math.min(Math.max(Number(c.req.query("meses")) || 12, 1), 24);

  const mesesChaves = ultimosMeses(meses);
  const historico = await listarHistoricoMensal(c.env.DB, clienteId, mesesChaves);

  const mesesLista = historico.map((h) => {
    const [, mesNum] = h.mes.split("-").map(Number);
    return {
      mes: h.mes,
      disponivel: h.disponivel,
      label: MESES[mesNum - 1],
      receitas: h.receitas,
      despesas: h.despesas,
      resultado: h.receitas - h.despesas,
      vencidas: h.vencidas,
    };
  });

  return c.json({ meses: mesesLista });
});
