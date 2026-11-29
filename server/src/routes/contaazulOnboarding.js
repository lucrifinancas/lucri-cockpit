import { Hono } from "hono";
import { exigirPapel } from "../auth/guard.js";
import { buscarClientePorId } from "../db/clientes.js";
import {
  salvarConexao,
  criarAutorizacaoPendente,
  consumirAutorizacaoPendente,
} from "../db/conexoesContaazul.js";
import { gerarUrlAutorizacao, trocarCodePorToken } from "../contaazul/oauth.js";
import { diagnosticoDoErro, diagnosticoLocal } from '../utils/diagnostico.js';

export const contaazulOnboardingRoutes = new Hono();

// Passo 1: gera o link de autorização pra um cliente específico.
// Só master/analista podem iniciar essa conexão.
contaazulOnboardingRoutes.get(
  "/autorizar/:clienteId",
  exigirPapel("master", "analista"),
  async (c) => {
    const clienteId = Number(c.req.param("clienteId"));
    const cliente = await buscarClientePorId(c.env.DB, clienteId);
    if (!cliente) {
      return c.json({ erro: "Cliente não encontrado." }, 404);
    }

    const state = crypto.randomUUID();
    await criarAutorizacaoPendente(c.env.DB, state, clienteId);

    const url = gerarUrlAutorizacao(c.env, state);
    return c.json({ url });
  }
);

// Passo 2: o Conta Azul redireciona o navegador pra cá depois que o cliente
// autoriza. Não tem sessão nossa aqui necessariamente (é o navegador vindo
// de outro site) — a segurança vem do "state", que só existe porque nós
// mesmos geramos no passo 1.
contaazulOnboardingRoutes.get("/callback", async (c) => {
  const code = c.req.query("code");
  const state = c.req.query("state");
  const urlApp = c.env.APP_URL;

  if (!code || !state) {
    return c.redirect(`${urlApp}/ajustes?contaazul=erro`);
  }

  const pendente = await consumirAutorizacaoPendente(c.env.DB, state);
  if (!pendente) {
    return c.redirect(`${urlApp}/ajustes?contaazul=erro`);
  }

  // A etapa distingue recusa do provedor de falha local ao gravar a conexão.
  let etapa = 'autorizacao';
  try {
    const tokens = await trocarCodePorToken(c.env, code);
    etapa = 'salvamento_tokens';
    await salvarConexao(c.env.DB, pendente.cliente_id, tokens);
    return c.redirect(`${urlApp}/ajustes?contaazul=sucesso`);
  } catch (error) {
    c.set('codigoErro', 'FALHA_CONEXAO_CONTA_AZUL');
    c.set('detalhesErro', { diagnostico: etapa === 'salvamento_tokens' ? diagnosticoLocal(etapa) : diagnosticoDoErro(error, etapa) });
    return c.redirect(`${urlApp}/ajustes?contaazul=erro`);
  }
});
