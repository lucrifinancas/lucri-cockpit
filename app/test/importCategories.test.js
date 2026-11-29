import test from 'node:test';
import assert from 'node:assert/strict';
import { lerBaseCategorias, previaCategorias } from '../src/data/importCategories.js';

/** Base artificial para validar correspondência e estados sem dados reais. */
const file = rows => JSON.stringify({formato:'referencia-de-categorias-por-nome-v1',ligacoes:rows});
const row = {tipo:'DESPESA',categoria_filha:'Aluguel',categoria_pai:'Imóvel',origem:'referencia_anterior'};

test('arquivo inválido, repetido, vazio ou grande é rejeitado',()=>{
  for(const text of ['x','{}',file([]),file([row,row]),file([{...row,tipo:'OUTRO'}])])assert.throws(()=>lerBaseCategorias(text));
  assert.throws(()=>lerBaseCategorias(file(Array(201).fill(row))));
});

test('IDs da origem nunca entram na prévia; só nome e tipo únicos da empresa',()=>{
  const base=lerBaseCategorias(file([{...row,id:'id-origem',categoria_id:'id-origem'}]));
  assert.equal(base[0].id,undefined);
  const groups={DESPESA:[],RECEITA:[]};
  const preview=previaCategorias(base,[{id:'id-destino',nome:' ALUGUEL ',tipo:'DESPESA'}],groups);
  assert.equal(preview[0].categoria_id,'id-destino');assert.equal(preview[0].status,'Disponível');assert.equal(preview[0].novoGrupo,true);
  assert.equal(previaCategorias(base,[{id:'x',nome:'Aluguel',tipo:'RECEITA'}],groups)[0].status,'Não encontrada nesta empresa');
});

test('preserva classificação, override, ambiguidade e pendências',()=>{
  const base=lerBaseCategorias(file([row]));const groups={DESPESA:[],RECEITA:[]};const cat={id:'x',nome:'Aluguel',tipo:'DESPESA'};
  assert.equal(previaCategorias(base,[{...cat,mae_id:3}],groups)[0].status,'Configuração existente: mantida');
  assert.equal(previaCategorias(base,[{...cat,is_despesa:false}],groups)[0].status,'Configuração existente: mantida');
  assert.equal(previaCategorias(base,[cat,{...cat,id:'y'}],groups)[0].status,'Nome ambíguo nesta empresa');
  assert.equal(previaCategorias(lerBaseCategorias(file([{...row,categoria_pai:null}])),[cat],groups)[0].status,'Sem grupo na base');
  assert.equal(lerBaseCategorias(file([{...row,origem:'regra_do_piloto'}]))[0].piloto,true);
});
