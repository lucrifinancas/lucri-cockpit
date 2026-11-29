/** Grupos Lucri usados no teste Growthex de 12/11/2026; não classificam lançamentos. */
export const CATEGORIAS_PADRAO = Object.freeze({
  maes: Object.freeze([
  "Bens Imobilizados da Empresa",
  "Despesas Administrativas",
  "Despesas com Colaboradores",
  "Despesas com Diretoria",
  "Despesas com Imóvel",
  "Despesas com Salários e Encargos",
  "Despesas com Vendas e Serviços",
  "Despesas com Veículos",
  "Despesas Comerciais",
  "Despesas Financeiras",
  "Empréstimos e Financiamentos",
  "Impostos sobre Vendas e sobre Serviços",
  "Outras Despesas",
  "Parcelamentos e Dívidas"
]),
  'maes-receita': Object.freeze([
  "Outras Receitas e Entradas",
  "Receitas de Vendas e de Serviços",
  "Receitas Financeiras"
]),
});

/** Adiciona somente grupos ausentes pelas rotas auditadas; repetir recupera falhas parciais.
 * Não escreve mapeamentos, não consulta o ERP e mantém o cliente capturado na chamada.
 */
export async function adicionarCategoriasPadrao(clienteId, request) {
  if (!Number.isSafeInteger(clienteId) || clienteId <= 0) throw new Error('Selecione uma empresa válida.');
  const listas = await Promise.all(Object.keys(CATEGORIAS_PADRAO).map(rota => request(`/api/clientes/${clienteId}/${rota}`)));
  let adicionadas = 0, existentes = 0;
  for (const [indice, [rota, nomes]] of Object.entries(CATEGORIAS_PADRAO).entries()) {
    const lista = listas[indice];
    if (!Array.isArray(lista) || lista.some(item => typeof item?.nome !== 'string')) throw new Error('Não foi possível conferir as categorias existentes. Tente novamente.');
    const conhecidos = new Set(lista.map(item => item.nome.trim().toLocaleLowerCase('pt-BR')));
    for (const nome of nomes) {
      if (conhecidos.has(nome.toLocaleLowerCase('pt-BR'))) { existentes++; continue; }
      try {
        await request(`/api/clientes/${clienteId}/${rota}`, { method: 'POST', body: JSON.stringify({ nome }) });
        adicionadas++;
      } catch (error) {
        // Outra sessão pode ter criado o grupo após a leitura; o backend verifica por empresa.
        if (error.status !== 409) throw error;
        existentes++;
      }
    }
  }
  return { adicionadas, existentes };
}
