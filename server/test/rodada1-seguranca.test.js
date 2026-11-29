/** Regressões AUD-05: banco SQLite em memória, relógio e identidades fictícios. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { dentroDoLimite, limparLimitesAntigos } from '../src/db/limiteTaxa.js';

/** Implementa somente a interface D1 usada pelo limitador, sem banco externo. */
function database(t) {
  const sql = new DatabaseSync(':memory:');
  sql.exec('CREATE TABLE limite_taxa (chave TEXT, janela INTEGER, contagem INTEGER, PRIMARY KEY(chave,janela))');
  t.after(() => sql.close());
  const db = { prepare(query) { let args = []; return {
    bind(...values) { args = values; return this; },
    async first() { return sql.prepare(query).get(...args); },
    async run() { return sql.prepare(query).run(...args); },
  }; } };
  return { db, sql };
}

for (const prefix of ['login:', 'reset:']) {
  test(`${prefix} permanece bloqueado após limpeza de telemetria`, async t => {
    const { db } = database(t);
    t.mock.method(Date, 'now', () => 1_800_000_000_000);
    t.mock.method(Math, 'random', () => 0); // Antes, forçava o DELETE global defeituoso.
    const key = prefix + 'pessoa@example.test';
    assert.equal(await dentroDoLimite(db, key, 1, 900), true);
    assert.equal(await dentroDoLimite(db, key, 1, 900), false);
    await dentroDoLimite(db, 'registros:99', 10, 60);
    await limparLimitesAntigos(db);
    assert.equal(await dentroDoLimite(db, key, 1, 900), false);
  });
}
test('janela muda na fronteira; incremento concorrente conserva contagem', async t => {
  const { db, sql } = database(t);
  let now = 899_000;
  t.mock.method(Date, 'now', () => now);
  const results = await Promise.all(Array.from({ length: 12 }, () => dentroDoLimite(db, 'login:fronteira@example.test', 10, 900)));
  assert.equal(results.filter(Boolean).length, 10);
  assert.equal(sql.prepare('SELECT contagem FROM limite_taxa').get().contagem, 12);
  now = 900_000;
  assert.equal(await dentroDoLimite(db, 'login:fronteira@example.test', 10, 900), true);
});
test('manutenção preserva duas janelas de cada duração e namespaces desconhecidos', async t => {
  const { db, sql } = database(t);
  const now = 1_800_000_000_000;
  for (const [prefix, seconds] of [['login:',900], ['reset:',900], ['registros:',60]]) {
    const current = Math.floor(now / 1000 / seconds);
    for (const offset of [-2,-1,0]) sql.prepare('INSERT INTO limite_taxa VALUES(?,?,1)').run(prefix+'fria',current+offset);
  }
  sql.exec("INSERT INTO limite_taxa VALUES('desconhecido:preservar',0,1)");
  await limparLimitesAntigos(db, now);
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM limite_taxa').get().n, 7);
});
test('erro na manutenção não libera tentativa excedente e política incompatível falha', async t => {
  const { db } = database(t);
  const prepare = db.prepare;
  db.prepare = query => query.startsWith('DELETE') ? { bind() { return this; }, async run() { throw new Error('Falha fictícia'); } } : prepare(query);
  assert.equal(await dentroDoLimite(db, 'login:falha@example.test', 1, 900), true);
  assert.equal(await dentroDoLimite(db, 'login:falha@example.test', 1, 900), false);
  await assert.doesNotReject(limparLimitesAntigos(db));
  await assert.rejects(dentroDoLimite(db, 'login:teste', 1, 60), /incompatível/);
});

test('namespace desconhecido não perde registros por inferência de duração',async t=>{
 const {db,sql}=database(t);
 t.mock.method(Date,'now',()=>900_000);
 sql.exec("INSERT INTO limite_taxa VALUES('futuro:teste',0,1)");
 assert.equal(await dentroDoLimite(db,'futuro:teste',5,120),true);
 assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM limite_taxa WHERE chave='futuro:teste'").get().n,2);
});
