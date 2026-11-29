import { diagnosticoSeguro, diagnosticoIntegridade } from '../utils/diagnostico.js';

/** Mantém o contrato HTTP legado; diagnóstico distingue os motivos da renovação. */
export class ContaAzulDesconectadaError extends Error {
  /** Não implica revogação confirmada; nenhuma credencial é incluída. */
  constructor(clienteId, diagnostico = null) {
    super(`Conexão do cliente ${clienteId} com o Conta Azul não pôde ser renovada.`);
    this.name = "ContaAzulDesconectadaError";
    this.diagnostico = diagnosticoSeguro(diagnostico);
  }
}

/** Incompletude/contrato upstream: nenhum total parcial pode ser consumido. */
export class ContaAzulIntegridadeError extends Error {
  /** Motivo enumerado e contagens apenas; nunca guardar payload ou credencial. */
  constructor(motivo, esperados = null, validos = 0) {
    super('A origem retornou dados incompletos ou inválidos. Tente novamente.');
    this.name = 'ContaAzulIntegridadeError';
    this.integridade = { estado: 'incompleta', motivo, itens_esperados: esperados, itens_validos: validos };
    this.diagnostico = diagnosticoIntegridade(motivo);
  }
}

/** Erro seguro da integração; não guarda cause, corpo HTTP ou URL com parâmetros. */
export class ContaAzulOperacaoError extends Error {
  /** Diagnóstico serve à observabilidade; as flags preservam classificação legada. */
  constructor(diagnostico) {
    super('Falha na comunicação ou operação da integração Conta Azul.');
    this.name = 'ContaAzulOperacaoError';
    this.diagnostico = diagnosticoSeguro(diagnostico);
    this.contaAzulStatus = this.diagnostico?.status_origem ?? undefined;
    this.contaAzulRede = this.diagnostico?.origem === 'comunicacao';
  }
}
