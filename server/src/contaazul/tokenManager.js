// Garante que sempre usamos um access_token válido pra um cliente — renova
// sozinho quando necessário, sem exigir ação humana.

import { buscarConexaoPorCliente, atualizarTokens } from "../db/conexoesContaazul.js";
import { renovarToken } from "./oauth.js";
import { ContaAzulDesconectadaError, ContaAzulOperacaoError } from "./errors.js";
import { diagnosticoDoErro, diagnosticoLocal } from '../utils/diagnostico.js';

const MARGEM_SEGURANCA_MS = 60_000; // renova 1 minuto antes de expirar de vez

function estaValido(conexao) {
  const expiraEm = new Date(conexao.expira_em).getTime();
  return expiraEm - MARGEM_SEGURANCA_MS > Date.now();
}

/** Preserva a recuperação concorrente; distingue operação local e resposta OAuth. */
export async function obterAccessTokenValido(db, env, clienteId) {
  let conexao;
  try { conexao = await buscarConexaoPorCliente(db, clienteId); }
  catch { throw new ContaAzulOperacaoError(diagnosticoLocal('leitura_conexao')); }
  if (!conexao) {
    return null; // cliente ainda não conectou o Conta Azul
  }

  if (estaValido(conexao)) {
    return conexao.access_token;
  }

  let etapa = 'renovacao_token';
  try {
    const novosTokens = await renovarToken(env, conexao.refresh_token);
    etapa = 'salvamento_tokens';
    await atualizarTokens(db, clienteId, novosTokens);
    return novosTokens.accessToken;
  } catch (error) {
    // Pode ser que outra requisição concorrente já tenha renovado esse
    // mesmo token entre o momento em que lemos e agora (o refresh_token do
    // Conta Azul só serve uma vez por renovação) — antes de desistir,
    // confere se já tem um token novo válido salvo.
    let conexaoAtualizada;
    try { conexaoAtualizada = await buscarConexaoPorCliente(db, clienteId); }
    catch { throw new ContaAzulOperacaoError(diagnosticoLocal('releitura_conexao')); }
    if (conexaoAtualizada && estaValido(conexaoAtualizada)) {
      return conexaoAtualizada.access_token;
    }

    // O chamador registra a falha de forma estruturada, sem tokens ou corpo da API.
    throw new ContaAzulDesconectadaError(clienteId, etapa === 'salvamento_tokens' ? diagnosticoLocal(etapa) : diagnosticoDoErro(error, etapa));
  }
}
