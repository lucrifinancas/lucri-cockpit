import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { sign } from 'hono/jwt';
import worker from '../src/index.js';
import { importarLigacoes, validarLigacoes } from '../src/db/importarCategorias.js';
const secret = 'somente-para-testes-de-registros';
function database(t) {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  const dir = new URL('../src/db/migrations/', import.meta.url);
  for (const name of readdirSync(dir).filter(name => name.endsWith('.sql') && !name.startsWith('._')).sort()) sql.exec(readFileSync(new URL(name, dir), 'utf8'));
  sql.exec(`INSERT INTO clientes (id, nome) VALUES (7, 'Empresa A'), (8, 'Empresa B');
    INSERT INTO usuarios (id, email, senha_hash, papel, cliente_id) VALUES
    (1,'admin@example.test','hash','master',NULL), (2,'analista@example.test','hash','analista',NULL), (3,'cliente@example.test','hash','cliente',7);`);
  const db = {
    prepare(query) {
      let args = [];
      return { bind(...values) { args = values; return this; },
        async first() { return sql.prepare(query).get(...args) ?? null; },
        async all() { return { results: sql.prepare(query).all(...args) }; },
        async run() { const result = sql.prepare(query).run(...args); return { meta: { last_row_id: Number(result.lastInsertRowid), changes: Number(result.changes) } }; },
      };
    },
    async batch(statements) {
      sql.exec('BEGIN');
      try { const results = []; for (const statement of statements) results.push(await statement.run()); sql.exec('COMMIT'); return results; }
      catch (error) { sql.exec('ROLLBACK'); throw error; }
    },
  };
  return { db, sql };
}
async function request(db, path, { method = 'GET', body, role = 'master', session = true, headers = {} } = {}) {
  const userId = { master: 1, analista: 2, cliente: 3 }[role];
  const token = session ? await sign({ sub: userId, versao: 1, exp: Math.floor(Date.now() / 1000) + 60 }, secret) : null;
  return worker.fetch(new Request(`https://api.example.test${path}`, { method,
    headers: { Origin: 'https://app.example.test', ...(token ? { Cookie: `lucri_sessao=${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }), { DB: db, APP_URL: 'https://app.example.test', JWT_SECRET: secret });
}
const audits = sql => sql.prepare('SELECT * FROM auditoria_categorias ORDER BY id').all();


/** Categorias fictícias: nenhum endpoint ou banco de produção participa destes testes. */
const rows = [
  { tipo: 'DESPESA', categoria_id: 'cat-1', categoria_nome: 'Aluguel fictício', categoria_pai: 'Imóvel' },
  { tipo: 'RECEITA', categoria_id: 'cat-2', categoria_nome: 'Serviços fictícios', categoria_pai: 'Serviços' },
];
const ctx = { usuarioId: 1, papel: 'master', requestId: 'importacao-ficticia' };

test('importação aditiva é auditada e repetir não duplica nem altera outra empresa', async t => {
  const {db,sql} = database(t);
  sql.exec("INSERT INTO categoria_mae(cliente_id,nome) VALUES(8,'Imóvel')");
  assert.deepEqual(await importarLigacoes(db,7,rows,ctx),{adicionadas:2,mantidas:0});
  assert.equal(sql.prepare('SELECT COUNT(*) n FROM categoria_mae WHERE cliente_id=7').get().n,1);
  assert.equal(audits(sql).length,2);
  assert.equal(JSON.parse(audits(sql)[0].depois_json)[0].mae_nome,'Imóvel');
  assert.equal(audits(sql)[0].usuario_id,1);
  assert.deepEqual(await importarLigacoes(db,7,rows,ctx),{adicionadas:0,mantidas:2});
  assert.equal(audits(sql).length,2);
  assert.equal(sql.prepare('SELECT COUNT(*) n FROM categoria_mae WHERE cliente_id=8').get().n,1);
});

test('preserva vínculos e override que exclui despesa, inclusive após prévia antiga', async t => {
  const {db,sql}=database(t);
  sql.exec("INSERT INTO categoria_mae(id,cliente_id,nome) VALUES(10,7,'Escolha manual'); INSERT INTO categoria_despesa(cliente_id,categoria_id,categoria_nome,is_despesa,mae_id) VALUES(7,'cat-1','Aluguel fictício',1,10), (7,'cat-3','Não é despesa',0,NULL)");
  await importarLigacoes(db,7,[...rows,{tipo:'DESPESA',categoria_id:'cat-3',categoria_nome:'Não é despesa',categoria_pai:'Imóvel'}],ctx);
  assert.equal(sql.prepare("SELECT mae_id FROM categoria_despesa WHERE categoria_id='cat-1'").get().mae_id,10);
  assert.equal(sql.prepare("SELECT is_despesa FROM categoria_despesa WHERE categoria_id='cat-3'").get().is_despesa,0);
  assert.equal(sql.prepare('SELECT COUNT(*) n FROM categoria_mae').get().n,1);
});

test('erro na segunda lista desfaz pais, vínculos e auditoria da primeira', async t => {
  const {db,sql}=database(t);
  sql.exec("CREATE TRIGGER falha_ficticia BEFORE INSERT ON categoria_receita BEGIN SELECT RAISE(ABORT, 'falha fictícia'); END");
  await assert.rejects(importarLigacoes(db,7,rows,ctx),/falha fictícia/);
  assert.equal(sql.prepare('SELECT COUNT(*) n FROM categoria_mae').get().n,0);
  assert.equal(sql.prepare('SELECT COUNT(*) n FROM categoria_despesa').get().n,0);
  assert.equal(audits(sql).length,0);
});

test('liga grupo já existente sem duplicar caixa e mantém parâmetros SQL literais', async t=>{
  const {db,sql}=database(t);
  sql.exec("INSERT INTO categoria_mae(cliente_id,nome) VALUES(7,'IMÓVEL')");
  await importarLigacoes(db,7,[rows[0]],ctx);
  assert.equal(sql.prepare('SELECT COUNT(*) n FROM categoria_mae').get().n,1);
  await importarLigacoes(db,7,[{...rows[0],categoria_id:'cat-3',categoria_nome:'Outro',categoria_pai:"Taxas d'água"}],ctx);
  assert.equal(sql.prepare('SELECT COUNT(*) n FROM clientes').get().n,2);
});

test('rota exige administrador e rejeita payload inválido antes de consultar ERP',async t=>{
  const {db}=database(t);
  for(const role of ['cliente','analista'])assert.equal((await request(db,'/api/clientes/7/categorias/importar',{method:'POST',role,body:{ligacoes:rows}})).status,403);
  assert.equal((await request(db,'/api/clientes/7/categorias/importar',{method:'POST',session:false,body:{ligacoes:rows}})).status,401);
  assert.equal((await request(db,'/api/clientes/7/categorias/importar',{method:'POST',body:{ligacoes:[]}})).status,400);
  assert.equal((await request(db,'/api/clientes/NaN/categorias/importar',{method:'POST',body:{ligacoes:rows}})).status,400);
  assert.equal((await request(db,'/api/clientes/999/categorias/importar',{method:'POST',body:{ligacoes:rows}})).status,404);
  assert.equal(validarLigacoes([...rows,rows[0]]),false);
  assert.equal(validarLigacoes(Array(201).fill(rows[0])),false);
});

test('rota revalida ID e ambiguidade no catálogo da empresa e aceita seleção válida',async t=>{
  const {db,sql}=database(t);
  sql.exec("INSERT INTO conexoes_contaazul(cliente_id,access_token,refresh_token,expira_em) VALUES(7,'ficticio','ficticio','2099-01-01T00:00:00Z')");
  const catalog=rows.map(row=>({id:row.categoria_id,nome:row.categoria_nome,tipo:row.tipo}));
  t.mock.method(globalThis,'fetch',async url=>{
    assert.match(String(url),/^https:\/\/api-v2.contaazul.com\/v1\/categorias\?/);
    return Response.json({itens:catalog,itens_totais:catalog.length});
  });
  const path='/api/clientes/7/categorias/importar';
  assert.equal((await request(db,path,{method:'POST',body:{ligacoes:[{...rows[0],categoria_id:'id-de-outra-empresa'}]}})).status,409);
  assert.equal(audits(sql).length,0);
  catalog.push({...catalog[0],id:'duplicada'});
  assert.equal((await request(db,path,{method:'POST',body:{ligacoes:[rows[0]]}})).status,409);
  catalog.pop();
  const resp=await request(db,path,{method:'POST',body:{ligacoes:rows}});
  assert.equal(resp.status,200);assert.deepEqual(await resp.json(),{adicionadas:2,mantidas:0});
});


test('200 categorias usam lote de tamanho constante e nomes compartilhados não duplicam pais', async t => {
  const {db,sql}=database(t);
  const items=Array.from({length:200},(_,i)=>({...rows[0],categoria_id:`ficticia-${i}`,categoria_nome:`Categoria ${i}`}));
  const batch=db.batch.bind(db);let max=0;
  db.batch=statements=>{max=Math.max(max,statements.length);return batch(statements);};
  assert.deepEqual(await importarLigacoes(db,7,items,ctx),{adicionadas:200,mantidas:0});
  assert.ok(max<=10);
  assert.equal(sql.prepare('SELECT COUNT(*) n FROM categoria_mae').get().n,1);
});
