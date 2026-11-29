// Limitador de tentativas simples, em janelas fixas, guardado no D1 — sem
// precisar de nenhum serviço extra. Ver RELATORIO-SEGURANCA-2026-09-24.md,
// achado 3 (login e recuperação de senha sem limitação nenhuma hoje).
//
// `chave` identifica o que está sendo limitado (ex: "login:fulano@x.com" ou
// "reset:fulano@x.com"). `janelaSegundos` é o tamanho da janela de tempo
// (ex: 900 = 15 min) e `limite` é quantas tentativas cabem nela.
/** Incrementa atomicamente uma janela fixa, sem comparar durações distintas. */
export async function dentroDoLimite(db, chave, limite, janelaSegundos) {
  if (!Number.isSafeInteger(limite) || limite < 1 || !Number.isSafeInteger(janelaSegundos) || janelaSegundos < 1) throw new TypeError('Política de limite inválida.');
  const politica = POLITICAS.find(({ prefixo }) => chave.startsWith(prefixo));
  if (politica && politica.segundos !== janelaSegundos) throw new TypeError('Janela incompatível com o namespace.');
  const janela = Math.floor(Date.now() / 1000 / janelaSegundos);

  const linha = await db
    .prepare(
      `INSERT INTO limite_taxa (chave, janela, contagem) VALUES (?, ?, 1)
       ON CONFLICT (chave, janela) DO UPDATE SET contagem = contagem + 1
       RETURNING contagem`
    )
    .bind(chave, janela)
    .first();

  // Falhar na retenção nunca pode zerar/liberar um contador ou negar o serviço.
  if (politica) {
    try {
      await db.prepare('DELETE FROM limite_taxa WHERE chave = ? AND janela < ?').bind(chave, janela - 1).run();
    } catch { console.error(JSON.stringify({ evento: 'falha_manutencao_limite' })); }
  } else console.warn(JSON.stringify({ evento: 'namespace_limite_desconhecido' }));

  return linha.contagem <= limite;
}

/** Políticas existentes; mudança de duração exige versionar o namespace. */
const POLITICAS = [{ prefixo: 'login:', segundos: 900 }, { prefixo: 'reset:', segundos: 900 }, { prefixo: 'registros:', segundos: 60 }, { prefixo: 'mcp:', segundos: 60 }, { prefixo: 'mcp-oauth:', segundos: 60 }];

/** Remove até 500 linhas antigas por namespace, preservando duas janelas. */
export async function limparLimitesAntigos(db, agora = Date.now()) {
  for (const { prefixo, segundos } of POLITICAS) {
    try {
      await db.prepare('DELETE FROM limite_taxa WHERE rowid IN (SELECT rowid FROM limite_taxa WHERE chave LIKE ? AND janela < ? LIMIT 500)')
        .bind(`${prefixo}%`, Math.floor(agora / 1000 / segundos) - 1).run();
    } catch { console.error(JSON.stringify({ evento: 'falha_manutencao_limite', namespace: prefixo })); }
  }
}
