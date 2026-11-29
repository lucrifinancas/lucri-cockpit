/** Texto administrativo sobre eventos fictícios; sem inferir culpa de um status. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { describeDiagnostic } from '../src/data/errorDiagnostics.js';
const base={versao:1,origem:'resposta_conta_azul',etapa:'renovacao_token',tipo:'HTTP_PROVEDOR',status_origem:503,tentativas:1,duracao_ms:120,codigo_oauth:'server_error'};
test('mostra evidência HTTP do provedor e etapa, com ressalva de responsabilidade',()=>{
 const info=describeDiagnostic(base);assert.equal(info.source,'Resposta da Conta Azul');assert.ok(info.lines.some(([name,value])=>name==='HTTP da Conta Azul'&&value==='503'));assert.match(info.hint,/não determina/);
});
test('comunicação sem HTTP e erro local têm orientações distintas',()=>{
 const network=describeDiagnostic({...base,origem:'comunicacao',tipo:'REDE',status_origem:null});assert.match(network.hint,/não é possível atribuir/);
 const local=describeDiagnostic({...base,origem:'cockpit',tipo:'PERSISTENCIA',etapa:'salvamento_tokens',status_origem:null});assert.equal(local.source,'Operação interna do Cockpit');assert.match(local.hint,/não comprova indisponibilidade/);
});
test('legado e valores desconhecidos não inventam diagnóstico; extras não aparecem',()=>{
 assert.equal(describeDiagnostic(null),null);assert.equal(describeDiagnostic({...base,origem:'segredo'}),null);
 const info=describeDiagnostic({...base,body:'segredo',codigo_oauth:'segredo',status_origem:999,tentativas:99,duracao_ms:-2});assert.ok(!JSON.stringify(info).includes('segredo'));assert.ok(!JSON.stringify(info).includes('999'));
});
