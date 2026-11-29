import { Hono } from "hono";
import { exigirLeituraCliente } from "../auth/guard.js";
import { obterAccessTokenValido } from "../contaazul/tokenManager.js";
import { resolverPeriodo } from "../utils/periodo.js";
import {
  criarOrcamentoLeitura,
  buscarContasAPagar,
  buscarContasAReceber,
  buscarContasBancarias,
  buscarSaldoConta,
} from "../contaazul/api.js";

export const homeRoutes = new Hono();

homeRoutes.get("/:clienteId/home", exigirLeituraCliente(), async (c) => {
  const clienteId = Number(c.req.param("clienteId"));
  const periodo = resolverPeriodo(c);
  const { de, ate } = periodo;
  const leitura = criarOrcamentoLeitura();

  const accessToken = await obterAccessTokenValido(c.env.DB, c.env, clienteId);
  if (!accessToken) {
    return c.json({ erro: "Cliente ainda não conectou o Conta Azul." }, 404);
  }

  const [contasAPagar, contasAReceber, contasBancarias] = await Promise.all([
    buscarContasAPagar(accessToken, { de, ate }, leitura),
    buscarContasAReceber(accessToken, { de, ate }, leitura),
    buscarContasBancarias(accessToken, leitura),
  ]);

  // Só contas ativas — o Conta Azul mantém conta desativada (ex: Asaas)
  // na listagem mesmo assim, e não deve entrar em saldo/soma nenhuma.
  const contasAtivas = contasBancarias.itens.filter((conta) => conta.ativo);

  // O saldo não vem junto da listagem — é um endpoint próprio por conta
  // (GET /conta-financeira/:id/saldo-atual), por isso a busca separada.
  const contasComSaldo = await Promise.all(
    contasAtivas.map(async (conta) => ({
      id: conta.id,
      banco: conta.nome,
      agencia: conta.agencia,
      numero: conta.numero,
      tipo: conta.tipo,
      saldo: await buscarSaldoConta(accessToken, conta.id, leitura),
    }))
  );

  const saldoTotal = contasComSaldo.reduce((soma, conta) => soma + conta.saldo, 0);

  return c.json({
    periodo,
    integridade: { estado: "completa" },
    contas_a_pagar: contasAPagar.totais,
    contas_a_receber: contasAReceber.totais,
    contas_bancarias: contasComSaldo,
    saldo_total: saldoTotal,
  });
});
