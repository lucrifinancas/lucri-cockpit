/** Regressões de storage, contratos e valores fictícios, sem browser ou API real. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readPeriodPreference } from '../src/data/periodPreference.js';
import { rangeProblem, formatBusinessTimestamp } from '../src/data/period.js';
import { reconciliation, previousExpenseTotal, validateFinanceResponse } from '../src/data/financeResponse.js';

for(const raw of ['{','null','[]','42','{"preset":"custom","custom":{"start":"2026-02-30","end":"2026-03-01"},"month":"2026-02"}','{"preset":"mes","month":"2026-13"}']) {
  test(`preferência inválida abre aplicação com aviso: ${raw}`,()=>{
    const result=readPeriodPreference(()=>({getItem:()=>raw}));
    assert.equal(result.state.preset,'mes'); assert.ok(result.notice);
  });
}
test('storage bloqueado e Todos legado têm recuperação explícita',()=>{
  assert.equal(readPeriodPreference(()=>{throw new Error('Storage bloqueado');}).state.preset,'mes');
  const legacy=readPeriodPreference(()=>({getItem:()=>'{"preset":"todos"}'}));
  assert.match(legacy.notice,/Todos os dados.*indisponível/);
});
test('preferência válida permanece, com intervalo inclusivo limitado',()=>{
  const saved={preset:'custom',month:'2026-10',custom:{start:'2026-10-01',end:'2026-10-31'}};
  assert.deepEqual(readPeriodPreference(()=>({getItem:()=>JSON.stringify(saved)})).state,saved);
  assert.equal(rangeProblem({start:'2026-01-01',end:'2026-12-31'}),null);
  assert.match(rangeProblem({start:'2024-01-01',end:'2024-12-31'}),/365/);
});
test('timestamp ISO/SQLite segue São Paulo e não inventa fuso de ERP',()=>{
  for(const date of ['2026-11-02T02:30:00Z','2026-11-02 02:30:00']) assert.match(formatBusinessTimestamp(date),/01\/11.*23:30/);
  assert.equal(formatBusinessTimestamp('2026-11-02T02:30:00'),'');
});
test('60+40 não vira 54+36: diferença preservada com sinal',()=>{
  const items=[{valor:60},{valor:40}];
  assert.deepEqual(reconciliation(items,90),{state:'divergente',total:100,difference:-10});
  assert.deepEqual(items,[{valor:60},{valor:40}]);
  assert.equal(reconciliation([],30).difference,30);
  assert.equal(reconciliation([{valor:0.1},{valor:0.2}],0.3).difference,0);
});
test('incompleto, outra base e agregado indisponível não geram conciliação falsa',()=>{
  for(const options of [{complete:false},{comparable:false}]) assert.equal(reconciliation([{valor:100}],90,options).difference,null);
  assert.equal(reconciliation([{valor:100}],null).difference,null);
});
test('despesa anterior indisponível não é zero; zero completo continua zero',()=>{
  assert.equal(previousExpenseTotal(null),null);
  assert.equal(previousExpenseTotal([]),0);
  assert.equal(previousExpenseTotal([{valor:60},{valor:40}]),100);
});
test('consumidor não aceita metadado antigo, parcial ou período/base diferentes',()=>{
  const range={start:'2026-10-01',end:'2026-10-31'};
  const response={periodo:{de:range.start,ate:range.end,fuso:'America/Sao_Paulo',inclusivo:true,base_temporal:'vencimento'},integridade:{estado:'completa'},total_pago:0,lancamentos:[]};
  assert.equal(validateFinanceResponse(response,range,'despesas'),response);
  for(const patch of [{integridade:{estado:'incompleta'}},{periodo:{...response.periodo,base_temporal:'liquidacao'}},{periodo:{...response.periodo,ate:'2026-10-30'}},{integridade:undefined}]) assert.throws(()=>validateFinanceResponse({...response,...patch},range,'despesas'));
});
