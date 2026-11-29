import test from 'node:test';
import assert from 'node:assert/strict';
import { adicionarCategoriasPadrao, CATEGORIAS_PADRAO } from '../src/data/defaultCategories.js';

/** API fictícia isolada por empresa; falhas simulam interrupção e criação concorrente. */
function fixture() {
  const lists = { maes: [{ id: 1, nome: 'Grupo personalizado' }, { id: 2, nome: 'despesas administrativas' }], 'maes-receita': [] };
  const calls = [];
  const request = async (path, options = {}) => {
    calls.push({ path, options });
    assert.match(path, /^\/api\/clientes\/7\/(maes|maes-receita)$/);
    const key = path.split('/').at(-1);
    if (!options.method) return lists[key].map(item => ({ ...item }));
    assert.equal(options.method, 'POST');
    const { nome } = JSON.parse(options.body);
    const item = { id: 100 + calls.length, nome };
    lists[key].push(item);
    return item;
  };
  return { lists, calls, request };
}

test('adiciona só ausentes, preserva personalizado e diferenças de caixa; repetir não escreve', async () => {
  const f = fixture();
  const result = await adicionarCategoriasPadrao(7, f.request);
  assert.deepEqual(result, { adicionadas: 16, existentes: 1 });
  assert.equal(f.lists.maes[0].nome, 'Grupo personalizado');
  assert.equal(f.lists.maes.length, 15);
  assert.equal(f.lists['maes-receita'].length, 3);
  const before = f.calls.length;
  assert.deepEqual(await adicionarCategoriasPadrao(7, f.request), { adicionadas: 0, existentes: 17 });
  assert.equal(f.calls.length - before, 2);
});

test('falha parcial é rejeitada e nova tentativa completa sem duplicar', async () => {
  const f = fixture(); let posts = 0;
  await assert.rejects(adicionarCategoriasPadrao(7, (path, options) => {
    if (options?.method && ++posts === 4) throw new Error('rede fictícia');
    return f.request(path, options);
  }), /rede fictícia/);
  const result = await adicionarCategoriasPadrao(7, f.request);
  assert.deepEqual(result, { adicionadas: 13, existentes: 4 });
  assert.equal(new Set(f.lists.maes.map(item => item.nome.toLowerCase())).size, 15);
});

test('409 por criação concorrente não interrompe os grupos seguintes', async () => {
  const f = fixture(); let conflict = false;
  const result = await adicionarCategoriasPadrao(7, async (path, options) => {
    if (options?.method && !conflict) {
      conflict = true; await f.request(path, options);
      throw Object.assign(new Error('já existe'), { status: 409 });
    }
    return f.request(path, options);
  });
  assert.deepEqual(result, { adicionadas: 15, existentes: 2 });
  assert.equal(f.lists['maes-receita'].length, 3);
});

test('sem permissão ou catálogo inválido não continua escrevendo', async () => {
  const f = fixture();
  await assert.rejects(adicionarCategoriasPadrao(7, (path, options) => {
    if (options?.method) throw Object.assign(new Error('proibido'), { status: 403 });
    return f.request(path, options);
  }), /proibido/);
  assert.equal(f.lists.maes.length, 2);
  await assert.rejects(adicionarCategoriasPadrao(7, async () => ({})), /conferir/);
});

test('cliente inválido é rejeitado sem qualquer chamada', async () => {
  for (const id of [null, 0, -1, NaN, '7', 1.2]) {
    await assert.rejects(adicionarCategoriasPadrao(id, () => assert.fail('não consultar')), /empresa válida/);
  }
  assert.equal(CATEGORIAS_PADRAO.maes.length, 14);
  assert.equal(CATEGORIAS_PADRAO['maes-receita'].length, 3);
});
