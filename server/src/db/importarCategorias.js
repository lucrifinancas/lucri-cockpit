import { prepararRegistros } from './registrosSchema.js';
import { snapshotMapeamento } from './auditoria.js';

/** Correspondência de nomes conserva acentos; não aproxima categorias diferentes. */
const normalizar = nome => String(nome ?? '').normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');

/** Valida payload pequeno e independente dos IDs do cliente de origem. */
export function validarLigacoes(ligacoes) {
  if (!Array.isArray(ligacoes) || !ligacoes.length || ligacoes.length > 200) return false;
  const ids = new Set();
  for (const row of ligacoes) {
    if (!row || !['DESPESA', 'RECEITA'].includes(row.tipo) || typeof row.categoria_id !== 'string' || !row.categoria_id.trim() || row.categoria_id.length > 200 || typeof row.categoria_nome !== 'string' || !row.categoria_nome.trim() || row.categoria_nome.length > 200 || typeof row.categoria_pai !== 'string' || !row.categoria_pai.trim() || row.categoria_pai.length > 120 || ids.has(row.categoria_id)) return false;
    ids.add(row.categoria_id);
  }
  return true;
}

/** Confere IDs exclusivamente no catálogo da empresa autorizada antes de qualquer escrita. */
export function conferirCatalogo(ligacoes, categorias) {
  return ligacoes.every(row => {
    const matches = categorias.filter(cat => cat.tipo === row.tipo && normalizar(cat.nome) === normalizar(row.categoria_nome));
    return matches.length === 1 && String(matches[0].id) === row.categoria_id;
  });
}

/** Insere vínculos ausentes e grupos em uma transação auditada, sem substituir configurações.
 * Retorna as quantidades efetivas, inclusive quando outra sessão gravou após a prévia.
 */
export async function importarLigacoes(db, clienteId, ligacoes, contexto = {}) {
  const groups = {};
  for (const [tipo, table] of [['DESPESA', 'categoria_mae'], ['RECEITA', 'categoria_mae_receita']]) {
    groups[tipo] = (await db.prepare(`SELECT id, nome FROM ${table} WHERE cliente_id = ?`).bind(clienteId).all()).results;
  }
  const rows = ligacoes.map(row => {
    const matches = groups[row.tipo].filter(group => normalizar(group.nome) === normalizar(row.categoria_pai));
    if (matches.length > 1) throw Object.assign(new Error('Há grupos com nomes ambíguos. Revise as categorias principais antes de importar.'), { status: 409 });
    const nome = matches[0]?.nome ?? row.categoria_pai.trim();
    if (!matches.length) groups[row.tipo].push({ nome });
    return { ...row, categoria_pai: nome };
  });
  await prepararRegistros(db);
  const statements = [], imports = [], events = [];
  for (const [tipo, kind, table, groupTable] of [['DESPESA', 'despesas', 'categoria_despesa', 'categoria_mae'], ['RECEITA', 'receitas', 'categoria_receita', 'categoria_mae_receita']]) {
    const selected = rows.filter(row => row.tipo === tipo);
    if (!selected.length) continue;
    const evento = crypto.randomUUID(), snapshot = snapshotMapeamento(kind);
    events.push({ evento, snapshot });
    statements.push(db.prepare(`INSERT INTO auditoria_categorias (evento_id, cliente_id, usuario_id, papel, request_id, versao, acao, antes_json, depois_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE((${snapshot}), 'null'), 'null')`).bind(evento, clienteId, contexto.usuarioId ?? null, contexto.papel ?? null, contexto.requestId ?? crypto.randomUUID(), contexto.versao ?? null, `mapeamento_${kind}`, clienteId));
    // Duas escritas por tipo, independentemente do número de categorias (máximo 200).
    // JSON é parâmetro vinculado; IDs, nomes e empresa nunca são interpolados no SQL.
    const payload = JSON.stringify(selected);
    const eligible = `NOT EXISTS (SELECT 1 FROM ${table} c WHERE c.cliente_id = ? AND c.categoria_id = json_extract(item.value, '$.categoria_id')${tipo === 'DESPESA' ? ' AND (c.mae_id IS NOT NULL OR c.is_despesa <> 1)' : ''})`;
    statements.push(db.prepare(`INSERT INTO ${groupTable} (cliente_id, nome)
      SELECT DISTINCT ?, json_extract(item.value, '$.categoria_pai') FROM json_each(?) item
      WHERE ${eligible} AND NOT EXISTS (SELECT 1 FROM ${groupTable} g WHERE g.cliente_id = ? AND g.nome = json_extract(item.value, '$.categoria_pai') COLLATE NOCASE)
      ON CONFLICT(cliente_id, nome) DO NOTHING`).bind(clienteId, payload, clienteId, clienteId));
    const parent = `(SELECT id FROM ${groupTable} g WHERE g.cliente_id = ? AND g.nome = json_extract(item.value, '$.categoria_pai') COLLATE NOCASE ORDER BY id LIMIT 1)`;
    imports.push(statements.length);
    statements.push(tipo === 'DESPESA'
      ? db.prepare(`INSERT INTO ${table} (cliente_id, categoria_id, categoria_nome, is_despesa, mae_id)
        SELECT ?, json_extract(item.value, '$.categoria_id'), json_extract(item.value, '$.categoria_nome'), 1, ${parent} FROM json_each(?) item WHERE ${eligible}
        ON CONFLICT(cliente_id, categoria_id) DO UPDATE SET mae_id = excluded.mae_id, atualizado_em = datetime('now') WHERE ${table}.mae_id IS NULL AND ${table}.is_despesa = 1`).bind(clienteId, clienteId, payload, clienteId)
      : db.prepare(`INSERT INTO ${table} (cliente_id, categoria_id, categoria_nome, mae_id)
        SELECT ?, json_extract(item.value, '$.categoria_id'), json_extract(item.value, '$.categoria_nome'), ${parent} FROM json_each(?) item WHERE ${eligible}
        ON CONFLICT(cliente_id, categoria_id) DO NOTHING`).bind(clienteId, clienteId, payload, clienteId));
  }
  for (const { evento, snapshot } of events) {
    statements.push(db.prepare(`UPDATE auditoria_categorias SET depois_json = COALESCE((${snapshot}), 'null') WHERE evento_id = ?`).bind(clienteId, evento));
    statements.push(db.prepare('DELETE FROM auditoria_categorias WHERE evento_id = ? AND antes_json = depois_json').bind(evento));
  }
  const results = await db.batch(statements);
  const adicionadas = imports.reduce((count, index) => count + (results[index].meta?.changes ?? 0), 0);
  return { adicionadas, mantidas: rows.length - adicionadas };
}
