/** Diagnóstico fechado: nunca aceitar mensagem, URL, stack ou payload arbitrário. */
const ORIGENS = new Set(['resposta_conta_azul', 'comunicacao', 'cockpit', 'indeterminada']);
const ETAPAS = new Set(['autorizacao', 'renovacao_token', 'consulta_dados', 'leitura_conexao', 'salvamento_tokens', 'releitura_conexao', 'salvamento_historico', 'operacao']);
const TIPOS = new Set(['HTTP_PROVEDOR', 'LIMITE_PROVEDOR', 'AUTORIZACAO_RECUSADA', 'CONFIGURACAO_INTEGRACAO', 'REDE', 'TEMPO_ESGOTADO', 'RESPOSTA_INVALIDA', 'DADOS_INCOMPLETOS', 'LIMITE_LOCAL', 'PERSISTENCIA', 'NAO_IDENTIFICADA']);
const OAUTH = new Set(['invalid_grant', 'invalid_client', 'invalid_request', 'unauthorized_client', 'temporarily_unavailable', 'server_error']);
const RECURSOS = new Set(['oauth_token', 'titulos_receber', 'titulos_pagar', 'categorias', 'contas_bancarias', 'saldo_bancario', 'estrutura_dre', 'conexao_local', 'historico_mensal']);
const MOTIVOS = new Set(['TEMPO_EXCEDIDO', 'LIMITE_REQUISICOES', 'LIMITE_PAGINAS', 'LIMITE_ITENS', 'JSON_INVALIDO', 'CONTRATO_INVALIDO', 'TOTAL_ALTERADO', 'VALOR_INVALIDO', 'AGREGADO_ALTERADO', 'PAGINA_VAZIA_ANTES_DO_TOTAL', 'ID_INVALIDO', 'ID_REPETIDO', 'TOTAL_EXCEDIDO']);

/** Cópia de campos permitidos e valores limitados; extras sensíveis são descartados. */
export function diagnosticoSeguro(value) {
  if (!value || value.versao !== 1 || !ORIGENS.has(value.origem) || !ETAPAS.has(value.etapa) || !TIPOS.has(value.tipo)) return null;
  const inteiro = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
  return { versao: 1, origem: value.origem, etapa: value.etapa, tipo: value.tipo,
    status_origem: inteiro(value.status_origem, 100, 599),
    tentativas: inteiro(value.tentativas, 1, 4), duracao_ms: inteiro(value.duracao_ms, 0, 86_400_000),
    codigo_oauth: OAUTH.has(value.codigo_oauth) ? value.codigo_oauth : null,
    motivo: MOTIVOS.has(value.motivo) ? value.motivo : null,
    recurso: RECURSOS.has(value.recurso) ? value.recurso : null };
}

/** Evidência HTTP prova uma resposta do provedor, não culpa/responsabilidade. */
export function diagnosticoHttp(status, etapa, medidas = {}, codigoOauth = null) {
  const tipo = status === 429 ? 'LIMITE_PROVEDOR' : codigoOauth === 'invalid_client' || codigoOauth === 'unauthorized_client' ? 'CONFIGURACAO_INTEGRACAO' : codigoOauth === 'invalid_grant' || [401, 403].includes(status) ? 'AUTORIZACAO_RECUSADA' : 'HTTP_PROVEDOR';
  return diagnosticoSeguro({ ...medidas, versao: 1, origem: 'resposta_conta_azul', etapa, tipo, status_origem: status, codigo_oauth: codigoOauth });
}

/** Falha em operação local conhecida; não transforma erro D1 em falha do ERP. */
export function diagnosticoLocal(etapa, tipo = 'PERSISTENCIA', medidas = {}) {
  return diagnosticoSeguro({ ...medidas, versao: 1, origem: 'cockpit', etapa, tipo, recurso: etapa === 'salvamento_historico' ? 'historico_mensal' : ['leitura_conexao', 'salvamento_tokens', 'releitura_conexao'].includes(etapa) ? 'conexao_local' : null });
}

/** Nome fechado da consulta; nunca guardar URL, query ou identificador da conta. */
export function recursoContaAzul(path) {
  if (path.endsWith('/contas-a-receber/buscar')) return 'titulos_receber';
  if (path.endsWith('/contas-a-pagar/buscar')) return 'titulos_pagar';
  if (path === '/categorias') return 'categorias';
  if (path === '/conta-financeira') return 'contas_bancarias';
  if (/^\/conta-financeira\/[^/]+\/saldo-atual$/.test(path)) return 'saldo_bancario';
  if (path === '/financeiro/categorias-dre') return 'estrutura_dre';
  return null;
}

/** Recupera somente evidência segura, sem ler mensagem/causa bruta do erro. */
export function diagnosticoDoErro(error, etapa = 'operacao') {
  const known = diagnosticoSeguro(error?.diagnostico);
  if (known) return known;
  if (Number.isInteger(error?.contaAzulStatus)) return diagnosticoHttp(error.contaAzulStatus, etapa);
  if (error?.contaAzulRede) return diagnosticoSeguro({ versao: 1, origem: 'comunicacao', etapa, tipo: 'REDE' });
  return diagnosticoSeguro({ versao: 1, origem: 'indeterminada', etapa, tipo: 'NAO_IDENTIFICADA' });
}

/** Limite local é distinto de resposta inválida ou timeout sem resposta confirmada. */
export function diagnosticoIntegridade(motivo) {
  const limite = ['LIMITE_REQUISICOES', 'LIMITE_PAGINAS', 'LIMITE_ITENS'].includes(motivo);
  return diagnosticoSeguro({ versao: 1, origem: limite ? 'cockpit' : motivo === 'TEMPO_EXCEDIDO' ? 'comunicacao' : 'resposta_conta_azul', etapa: 'consulta_dados', tipo: limite ? 'LIMITE_LOCAL' : motivo === 'TEMPO_EXCEDIDO' ? 'TEMPO_ESGOTADO' : motivo === 'JSON_INVALIDO' ? 'RESPOSTA_INVALIDA' : 'DADOS_INCOMPLETOS', motivo });
}
