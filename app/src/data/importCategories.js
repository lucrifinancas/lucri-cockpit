/** Comparação conservadora: mantém acentos e tipo, ignora apenas caixa e espaços. */
export function nomeCategoria(value) {
  return String(value ?? '').normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');
}

/** Lê somente a base por nomes; IDs e dados adicionais do arquivo nunca são usados. */
export function lerBaseCategorias(texto) {
  let base;
  try { base = JSON.parse(texto); } catch { throw new Error('Selecione um arquivo JSON válido.'); }
  if (base?.formato !== 'referencia-de-categorias-por-nome-v1' || !Array.isArray(base.ligacoes) || !base.ligacoes.length || base.ligacoes.length > 200) throw new Error('A base deve conter de 1 a 200 categorias no formato de referência Lucri.');
  const keys = new Set();
  return base.ligacoes.map(row => {
    if (!['DESPESA', 'RECEITA'].includes(row?.tipo) || typeof row.categoria_filha !== 'string' || !row.categoria_filha.trim() || row.categoria_filha.length > 200 || !(row.categoria_pai == null || typeof row.categoria_pai === 'string' && row.categoria_pai.trim() && row.categoria_pai.length <= 120)) throw new Error('A base contém categoria, tipo ou grupo inválido.');
    const key = `${row.tipo}:${nomeCategoria(row.categoria_filha)}`;
    if (keys.has(key)) throw new Error('A base contém categorias repetidas por nome e tipo. Corrija o arquivo antes de importar.');
    keys.add(key);
    return { tipo: row.tipo, categoria_filha: row.categoria_filha.trim(), categoria_pai: row.categoria_pai?.trim() ?? null, piloto: row.origem !== 'referencia_anterior' };
  });
}

/** Prévia sem escrita; só nomes únicos, sem vínculos anteriores, ficam disponíveis. */
export function previaCategorias(base, categorias, grupos) {
  if (!Array.isArray(categorias) || !Array.isArray(grupos?.DESPESA) || !Array.isArray(grupos?.RECEITA)) throw new Error('Não foi possível conferir as categorias desta empresa.');
  return base.map((row, index) => {
    const matches = categorias.filter(cat => cat.tipo === row.tipo && nomeCategoria(cat.nome) === nomeCategoria(row.categoria_filha));
    const pais = grupos[row.tipo].filter(grupo => nomeCategoria(grupo.nome) === nomeCategoria(row.categoria_pai));
    const cat = matches[0];
    const status = !row.categoria_pai ? 'Sem grupo na base' : !matches.length ? 'Não encontrada nesta empresa' : matches.length > 1 ? 'Nome ambíguo nesta empresa' : pais.length > 1 ? 'Grupo ambíguo nesta empresa' : (row.tipo === 'DESPESA' ? cat.mae_id != null || cat.is_despesa === false : cat.mae_receita_id != null) ? 'Configuração existente: mantida' : 'Disponível';
    return { ...row, key: index, status, novoGrupo: pais.length === 0, categoria_id: cat?.id, categoria_nome: cat?.nome };
  });
}
