/** Regressões AUD-01/06/26: nenhuma chamada de rede real ou dado de cliente. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolverPeriodo, hojeSaoPaulo } from '../src/utils/periodo.js';
import { buscarContasAReceber, buscarCategorias, criarOrcamentoLeitura } from '../src/contaazul/api.js';
import { computarMes, mesesEntre } from '../src/contaazul/historico.js';
import { causaHistorico } from '../src/utils/erroHistorico.js';

const interval = { de: '2026-10-01', ate: '2026-10-31' };
const totals = { todos: 100, pago: { valor: 90 }, vencido: { valor: 10 } };
/** Título fictício: vencimento não significa data de liquidação. */
const item = id => ({ id, total: 100, pago: 90, nao_pago: 10, data_vencimento: '2026-10-15' });
const page = (ids, total = 3) => ({ itens: ids.map(item), itens_totais: total, totais: totals });
const context = query => ({ req: { query: key => query[key] } });

for (const input of [{}, { de: '2026-01-01' }, { de:'2026-02-30',ate:'2026-03-01' }, {de:'2026-10-02',ate:'2026-10-01'}, {de:'2026-1-01',ate:'2026-01-02'}]) {
  test(`período inválido não cai em mês implícito: ${JSON.stringify(input)}`, () => {
    assert.throws(() => resolverPeriodo(context(input)), e => e.status === 400 && e.codigo === 'PERIODO_INVALIDO');
  });
}
test('365 datas inclusivas, bissexto e escopo integral têm contrato explícito', () => {
  const p = resolverPeriodo(context({de:'2026-01-01',ate:'2026-12-31'}));
  assert.equal(p.fuso,'America/Sao_Paulo'); assert.equal(p.base_temporal,'vencimento'); assert.equal(p.inclusivo,true);
  assert.throws(() => resolverPeriodo(context({de:'2024-01-01',ate:'2024-12-31'})), e => e.status===422);
  assert.throws(() => resolverPeriodo(context({escopo:'todos'})), e => e.codigo==='PERIODO_INTEGRAL_NAO_SUPORTADO');
  assert.equal(resolverPeriodo(context({de:'2024-02-29',ate:'2024-02-29'})).de,'2024-02-29');
});
test('dia/mês seguem São Paulo, inclusive regra histórica de horário de verão', () => {
  assert.equal(hojeSaoPaulo(new Date('2026-11-01T01:00:00Z')),'2026-10-31');
  assert.equal(hojeSaoPaulo(new Date('2018-12-01T02:30:00Z')),'2018-12-01');
  assert.deepEqual(mesesEntre(1,0,new Date('2026-11-01T01:00:00Z')),['2026-09','2026-10']);
});

/** Simula o ERP e acusa qualquer chamada fora da lista estrita de leitura. */
function source(t, pages) {
  const calls=[];
  t.mock.method(globalThis,'fetch',async (url, options) => {
    assert.match(String(url),/^https:\/\/api-v2\.contaazul\.com\/v1\/(financeiro\/eventos-financeiros\/contas-a-receber\/buscar|categorias|financeiro\/eventos-financeiros\/contas-a-pagar\/buscar)/);
    calls.push({ url:new URL(url), options });
    const value=pages[calls.length-1] ?? pages.at(-1);
    return value instanceof Response ? value : Response.json(value);
  });
  return calls;
}
test('páginas completas únicas retornam integridade e zero só quando confirmado',async t=>{
  const calls=source(t,[page(['A','B']),page(['C'])]);
  const result=await buscarContasAReceber('token-ficticio',interval);
  assert.equal(result.itens.length,3); assert.equal(result.integridade.estado,'completa');
  assert.equal(calls[1].url.searchParams.get('pagina'),'2');
  assert.equal(calls[0].url.searchParams.get('data_vencimento_de'),interval.de);
  assert.ok(calls[0].options.signal);
});
test('catálogo vazio completo é conhecido, sem zero inventado para lista ausente',async t=>{
  source(t,[{itens:[],itens_totais:0}]);
  assert.equal((await buscarCategorias('ficticio')).integridade.itens_validos,0);
});
const failures = [
  ['PAGINA_VAZIA_ANTES_DO_TOTAL',[page(['A','B']),page([])]],
  ['ID_REPETIDO',[page(['A','B']),page(['B'])]],
  ['TOTAL_ALTERADO',[page(['A']),page(['B'],4)]],
  ['TOTAL_EXCEDIDO',[page(['A','B'],1)]],
  ['CONTRATO_INVALIDO',[{itens:[],itens_totais:'0'}]],
  ['CONTRATO_INVALIDO',[{itens:null,itens_totais:0}]],
  ['VALOR_INVALIDO',[{...page(['A'],1),itens:[{...item('A'),pago:null}]}]],
  ['AGREGADO_ALTERADO',[page(['A']),{...page(['B']),totais:{...totals,todos:101}}]],
  ['ID_INVALIDO',[{...page(['A'],1),itens:[{...item('A'),id:null}]}]],
  ['LIMITE_ITENS',[page(['A'],2001)]],
  ['JSON_INVALIDO',[new Response('json fictício quebrado')]],
];
for(const [reason,pages] of failures) test(`coleção falha sem sucesso parcial: ${reason}`,async t=>{
  source(t,pages);
  await assert.rejects(buscarContasAReceber('ficticio',interval),e=>e.name==='ContaAzulIntegridadeError' && e.integridade.motivo===reason);
});
test('não mistura cache de páginas antigas',async t=>{
  let cacheReads=0,cacheWrites=0;
  const original=Object.getOwnPropertyDescriptor(globalThis,'caches');
  Object.defineProperty(globalThis,'caches',{configurable:true,value:{default:{match(){cacheReads++;return Response.json(page(['velho'],1));},put(){cacheWrites++;}}}});
  t.after(()=>{ if(original) Object.defineProperty(globalThis,'caches',original); else delete globalThis.caches; });
  source(t,[page(['novo'],1)]);
  assert.equal((await buscarContasAReceber('ficticio',interval)).itens[0].id,'novo');
  assert.equal(cacheReads+cacheWrites,0);
});
test('limites de páginas, tempo e subrequests falham fechados',async t=>{
  const calls=source(t,Array.from({length:10},(_,i)=>page([String(i)],11)));
  await assert.rejects(buscarContasAReceber('ficticio',interval),e=>e.integridade.motivo==='LIMITE_PAGINAS');
  assert.equal(calls.length,10);
  const expired=criarOrcamentoLeitura(); expired.ate=Date.now()-1;
  await assert.rejects(buscarContasAReceber('ficticio',interval,expired),e=>e.integridade.motivo==='TEMPO_EXCEDIDO');
  const exhausted=criarOrcamentoLeitura(); exhausted.chamadas=40;
  await assert.rejects(buscarContasAReceber('ficticio',interval,exhausted),e=>e.integridade.motivo==='LIMITE_REQUISICOES');
});
test('cálculo mensal não produz fotografia nova se a coleção for incompleta',async t=>{
  source(t,[page(['A']),page([]),{itens:[],itens_totais:0}]);
  const db={prepare(){return {async all(){return {results:[]};},bind(){return this;}};}};
  await assert.rejects(computarMes(db,'ficticio',7,'2026-10'), e=>causaHistorico(e)==='RESPOSTA_INCOMPLETA');
});

test('ordem de chaves JSON não é divergência monetária',async t=>{
 const reordered={vencido:{valor:10},pago:{valor:90},todos:100};
 source(t,[page(['A','B']),{...page(['C']),totais:reordered}]);
 assert.equal((await buscarContasAReceber('ficticio',interval)).integridade.estado,'completa');
});
test('deadline aborta uma chamada em andamento, sem retornar primeira página',async t=>{
 t.mock.method(globalThis,'fetch',async(url,{signal})=>new Promise((resolve,reject)=>{
  signal.addEventListener('abort',()=>reject(new DOMException('Timeout fictício','AbortError')),{once:true});
 }));
 const leitura=criarOrcamentoLeitura();leitura.ate=Date.now()+30;
 const keepAlive=setTimeout(()=>{},100);
 try{await assert.rejects(buscarContasAReceber('ficticio',interval,leitura),e=>e.integridade.motivo==='TEMPO_EXCEDIDO');}
 finally{clearTimeout(keepAlive);}
});
