import { diagnosticoSeguro } from './diagnostico.js';

const etapas = new Set(['autenticacao', 'consulta', 'salvamento']);
const causas = new Set(['CONEXAO_INTERROMPIDA', 'LIMITE_CONTA_AZUL', 'AUTORIZACAO_CONTA_AZUL', 'INDISPONIBILIDADE_CONTA_AZUL', 'RESPOSTA_CONTA_AZUL', 'REDE', 'RESPOSTA_INVALIDA', 'RESPOSTA_INCOMPLETA', 'NAO_IDENTIFICADA']);
/** Preserva os campos legados e acrescenta diagnóstico fechado quando existir. */
export function detalhesHistoricoSeguros(value) {
  if (!value || typeof value !== 'object') return null;
  const diagnostico = diagnosticoSeguro(value.diagnostico);
  return { mes: typeof value.mes === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value.mes) ? value.mes : null,
    etapa: etapas.has(value.etapa) ? value.etapa : null,
    causa: causas.has(value.causa) ? value.causa : 'NAO_IDENTIFICADA', ...(diagnostico ? { diagnostico } : {}) };
}

/** Reutiliza detalhes_json existente, sem migração e sem aceitar corpo arbitrário. */
export function detalhesErroSeguros(value, codigo) {
  if (codigo === 'FALHA_HISTORICO') return detalhesHistoricoSeguros(value);
  const diagnostico = diagnosticoSeguro(value?.diagnostico);
  return diagnostico ? { diagnostico } : null;
}
/** Classifica somente códigos seguros, sem armazenar payload da origem. */
export function causaHistorico(error) {
  const d = diagnosticoSeguro(error?.diagnostico);
  if (d?.status_origem === 429) return 'LIMITE_CONTA_AZUL';
  if (d?.status_origem >= 500) return 'INDISPONIBILIDADE_CONTA_AZUL';
  if (d && [401, 403].includes(d.status_origem)) return 'AUTORIZACAO_CONTA_AZUL';
  if (d?.origem === 'comunicacao') return 'REDE';
  if (error?.name === 'ContaAzulIntegridadeError') return 'RESPOSTA_INCOMPLETA';
  if (error?.name === 'ContaAzulDesconectadaError') return 'CONEXAO_INTERROMPIDA';
  if (error?.contaAzulStatus === 429) return 'LIMITE_CONTA_AZUL';
  if ([401, 403].includes(error?.contaAzulStatus)) return 'AUTORIZACAO_CONTA_AZUL';
  if (error?.contaAzulStatus >= 500 && error.contaAzulStatus <= 599) return 'INDISPONIBILIDADE_CONTA_AZUL';
  if (Number.isInteger(error?.contaAzulStatus)) return 'RESPOSTA_CONTA_AZUL';
  if (error?.contaAzulRede === true) return 'REDE';
  if (error?.name === 'SyntaxError') return 'RESPOSTA_INVALIDA';
  return 'NAO_IDENTIFICADA';
}
