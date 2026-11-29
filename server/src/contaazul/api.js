// Chamadas à API de dados do Conta Azul (separado de oauth.js, que cuida só
// da autenticação). Sempre recebe um access_token já válido — quem decide
// se precisa renovar é quem chama estas funções.

import { ContaAzulIntegridadeError, ContaAzulOperacaoError } from './errors.js';
import { diagnosticoSeguro, diagnosticoHttp, diagnosticoDoErro, recursoContaAzul } from '../utils/diagnostico.js';
import { dataCivilValida } from '../utils/periodo.js';

const BASE_URL = "https://api-v2.contaazul.com/v1";
const TAMANHO_PAGINA = 200; // tamanho pedido, sem presumir que toda a coleção cabe nele

// Cache das respostas do Conta Azul (Cache API do Cloudflare), pra não bater
// na API deles — que leva de 0,5 a 2 s por chamada — a cada abertura de tela
// ou troca de período. A chave inclui um hash do access_token, então cada
// cliente tem o seu cache e um cliente nunca enxerga dado de outro. Só guarda
// respostas de sucesso. Dado novo no Conta Azul pode levar até este tempo pra
// aparecer no dashboard.
const CACHE_TTL_SEGUNDOS = 180;

async function chaveCache(url, accessToken) {
  const bytes = new TextEncoder().encode(accessToken);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const id = [...new Uint8Array(hash)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
  return new Request(`https://cache.lucri.internal/${id}?u=${encodeURIComponent(url.toString())}`);
}

// A Home dispara vários pedidos ao Conta Azul ao mesmo tempo (home,
// entradas, saídas, despesas — alguns repetindo a mesma consulta) e, com o
// cache frio, o Conta Azul às vezes recusa um deles (limite de taxa / erro
// passageiro). Antes isso virava 500 direto e o usuário tinha que recarregar
// várias vezes (28/09). Agora: 429, 5xx ou falha de rede → espera e tenta de
// novo, até 3 vezes. Outros 4xx (ex.: 401) não adiantam repetir e voltam na
// hora. Respeita o Retry-After do Conta Azul, com teto de 3 s.
const ESPERAS_RETENTATIVA_MS = [300, 800, 1500];

/** Orçamento compartilhável por handler: 10s e 40 fetches, incluindo retries. */
export function criarOrcamentoLeitura() {
  return { ate: Date.now() + 10_000, chamadas: 0 };
}

/** Tenta dentro do orçamento; nunca reinicia a janela a cada página/retry. */
async function fetchComRetentativa(url, accessToken, signal, leitura, trace) {
  for (let tentativa = 0; ; tentativa++) {
    if (signal?.aborted || (leitura && Date.now() >= leitura.ate)) throw new ContaAzulIntegridadeError('TEMPO_EXCEDIDO');
    if (leitura && ++leitura.chamadas > 40) throw new ContaAzulIntegridadeError('LIMITE_REQUISICOES');
    const ultima = tentativa === ESPERAS_RETENTATIVA_MS.length;
    let resp;
    try {
      trace.tentativas++;
      resp = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` }, signal });
    } catch (erro) {
      if (signal?.aborted) throw new ContaAzulIntegridadeError('TEMPO_EXCEDIDO');
      if (ultima) throw new ContaAzulOperacaoError(diagnosticoSeguro({ versao: 1, origem: 'comunicacao', etapa: 'consulta_dados', tipo: 'REDE', tentativas: trace.tentativas, duracao_ms: Math.max(0, Date.now() - trace.inicio) }));
    }
    if (resp && (resp.ok || (resp.status !== 429 && resp.status < 500) || ultima)) {
      return resp;
    }

    await resp?.body?.cancel(); // descarta o corpo da resposta com erro antes de repetir
    const retryAfter = Number(resp?.headers.get("Retry-After"));
    const espera = retryAfter > 0 ? Math.min(retryAfter * 1000, 3000) : ESPERAS_RETENTATIVA_MS[tentativa];
    console.warn(JSON.stringify({ evento: 'conta_azul_retentativa', status: resp?.status ?? null, espera_ms: espera }));
    await new Promise((r) => setTimeout(r, espera));
  }
}

// `cache: false` pra dado que precisa ser "de agora" (ex.: saldo em conta).
/** Lê JSON com cache apenas quando permitido; travessias usam leitura fresca. */
async function chamarApi(path, accessToken, params = {}, { cache = true, leitura } = {}) {
  const url = new URL(`${BASE_URL}${path}`);
  for (const [chave, valor] of Object.entries(params)) {
    url.searchParams.set(chave, valor);
  }

  const usaCache = cache && typeof caches !== "undefined";
  const chave = usaCache ? await chaveCache(url, accessToken) : null;
  if (usaCache) {
    const guardado = await caches.default.match(chave);
    if (guardado) return guardado.json();
  }

  if (leitura && Date.now() >= leitura.ate) throw new ContaAzulIntegridadeError('TEMPO_EXCEDIDO');
  const signal = leitura ? AbortSignal.timeout(Math.max(1, leitura.ate - Date.now())) : undefined;
  const trace = { inicio: Date.now(), tentativas: 0 };
  const medidas = () => ({ tentativas: trace.tentativas, duracao_ms: Math.max(0, Date.now() - trace.inicio), recurso: recursoContaAzul(path) });
  let resp;
  try { resp = await fetchComRetentativa(url, accessToken, signal, leitura, trace); }
  catch (error) {
    error.diagnostico = diagnosticoSeguro({ ...diagnosticoDoErro(error, 'consulta_dados'), ...medidas() });
    throw error;
  }

  if (!resp.ok) {
    await resp.body?.cancel();
    throw new ContaAzulOperacaoError(diagnosticoHttp(resp.status, 'consulta_dados', medidas()));
  }

  let dados;
  try { dados = await resp.json(); }
  catch {
    const error = new ContaAzulIntegridadeError(signal?.aborted ? 'TEMPO_EXCEDIDO' : 'JSON_INVALIDO');
    error.diagnostico = diagnosticoSeguro({ ...error.diagnostico, ...medidas(), status_origem: resp.status });
    throw error;
  }
  if (usaCache) {
    await caches.default.put(
      chave,
      new Response(JSON.stringify(dados), {
        headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${CACHE_TTL_SEGUNDOS}` },
      })
    );
  }
  return dados;
}

/** Compara conteúdo de agregados, sem confundir ordem das chaves JSON com drift. */
function agregadoCanonico(value) {
  if (Array.isArray(value)) return value.map(agregadoCanonico);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, agregadoCanonico(value[key])]));
  return value;
}

/** Rejeita drift, duplicidade e truncamento; máximo de 10 páginas/2.000 itens. */
async function chamarApiPaginado(path, accessToken, params = {}, leitura = criarOrcamentoLeitura()) {
  const financeiro = path.includes('/eventos-financeiros/');
  let primeira;
  const itens = [], ids = new Set();
  for (let pagina = 1; pagina <= 10; pagina++) {
    const dados = await chamarApi(path, accessToken, { ...params, tamanho_pagina: TAMANHO_PAGINA, pagina }, { cache: false, leitura });
    const falhar = (motivo) => {
      const error = new ContaAzulIntegridadeError(motivo, primeira?.itens_totais ?? null, itens.length);
      error.diagnostico = diagnosticoSeguro({ ...error.diagnostico, recurso: recursoContaAzul(path) });
      throw error;
    };
    if (!Array.isArray(dados?.itens) || !Number.isSafeInteger(dados.itens_totais) || dados.itens_totais < 0) falhar('CONTRATO_INVALIDO');
    if (dados.itens_totais > 2000) falhar('LIMITE_ITENS');
    if (!primeira) primeira = dados;
    if (dados.itens_totais !== primeira.itens_totais) falhar('TOTAL_ALTERADO');
    if (financeiro && (!Number.isFinite(dados.totais?.todos) || !Number.isFinite(dados.totais?.pago?.valor) || !Number.isFinite(dados.totais?.vencido?.valor))) falhar('VALOR_INVALIDO');
    if (financeiro && JSON.stringify(agregadoCanonico(dados.totais)) !== JSON.stringify(agregadoCanonico(primeira.totais))) falhar('AGREGADO_ALTERADO');
    if (!dados.itens.length && itens.length < primeira.itens_totais) falhar('PAGINA_VAZIA_ANTES_DO_TOTAL');
    for (const item of dados.itens) {
      if (!item || !((typeof item.id === 'string' && item.id.trim()) || (typeof item.id === 'number' && Number.isFinite(item.id)))) falhar('ID_INVALIDO');
      const id = String(item.id);
      if (ids.has(id)) falhar('ID_REPETIDO');
      if (financeiro && (!['total', 'pago', 'nao_pago'].every(key => Number.isFinite(item[key])) || !dataCivilValida(item.data_vencimento))) falhar('VALOR_INVALIDO');
      ids.add(id);
      itens.push(item);
    }
    if (itens.length > primeira.itens_totais) falhar('TOTAL_EXCEDIDO');
    if (Date.now() >= leitura.ate) falhar('TEMPO_EXCEDIDO');
    if (itens.length === primeira.itens_totais) return { ...primeira, itens, integridade: { estado: 'completa', itens_esperados: primeira.itens_totais, itens_validos: itens.length } };
  }
  throw new ContaAzulIntegridadeError('LIMITE_PAGINAS', primeira?.itens_totais, itens.length);
}

/** Títulos por vencimento; não representa descoberta de liquidações. */
export function buscarContasAPagar(accessToken, { de, ate }, leitura) {
  return chamarApiPaginado("/financeiro/eventos-financeiros/contas-a-pagar/buscar", accessToken, {
    data_vencimento_de: de,
    data_vencimento_ate: ate,
  }, leitura);
}

/** Títulos por vencimento; preserva valores pagos acumulados do ERP. */
export function buscarContasAReceber(accessToken, { de, ate }, leitura) {
  return chamarApiPaginado("/financeiro/eventos-financeiros/contas-a-receber/buscar", accessToken, {
    data_vencimento_de: de,
    data_vencimento_ate: ate,
  }, leitura);
}

/** Catálogo integral validado antes de consultar saldos. */
export function buscarContasBancarias(accessToken, leitura) {
  return chamarApiPaginado("/conta-financeira", accessToken, {}, leitura);
}

/** Não aceitar catálogo parcial para classificação de despesas. */
export function buscarCategorias(accessToken, leitura) {
  return chamarApiPaginado("/categorias", accessToken, {}, leitura);
}

/** Saldo observado, sem tratar campo inválido como zero. */
export async function buscarSaldoConta(accessToken, contaId, leitura = criarOrcamentoLeitura()) {
  const dados = await chamarApi(`/conta-financeira/${contaId}/saldo-atual`, accessToken, {}, { cache: false, leitura });
  if (!Number.isFinite(dados?.saldo_atual)) throw new ContaAzulIntegridadeError('VALOR_INVALIDO');
  return dados.saldo_atual;
}

// Estrutura oficial de DRE do cliente (grupos, subgrupos e quais categorias
// financeiras pertencem a cada um) — configurada no próprio Conta Azul,
// normalmente pelo contador da empresa. Não é uma lista paginada, é uma
// árvore só, por isso não usa chamarApiPaginado.
/** Estrutura interna, lida dentro do mesmo orçamento das coleções da DRE. */
export function buscarEstruturaDre(accessToken, leitura = criarOrcamentoLeitura()) {
  return chamarApi("/financeiro/categorias-dre", accessToken, {}, { cache: false, leitura });
}
