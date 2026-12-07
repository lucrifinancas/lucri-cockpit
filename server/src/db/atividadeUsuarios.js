/** Registros agregados de uso do Cockpit em UTC, separados de MCP e acesso assistido. */
const INTERVALO_MS = 5 * 60 * 1000;

/** Persiste login efetivo ou atividade com janela de cinco minutos; nunca retrocede instantes.
 * `metodo` é informado apenas após autenticação por senha ou Google, nunca ao renovar sessão.
 * O relógio é do servidor; `agora` permite testes determinísticos sem dados reais.
 */
export async function registrarAtividade(db, usuarioId, { metodo = null, agora = new Date() } = {}) {
  if (!Number.isSafeInteger(usuarioId) || usuarioId <= 0) throw new Error('Usuário inválido para atividade');
  if (metodo !== null && !['senha', 'google'].includes(metodo)) throw new Error('Método de login inválido');
  const instante = agora.toISOString();
  const limite = new Date(agora.getTime() - INTERVALO_MS).toISOString();
  return db.prepare(`INSERT INTO usuario_atividade (usuario_id, ultimo_login_em, metodo_login, ultima_atividade_em)
    SELECT id, ?, ?, ? FROM usuarios WHERE id = ? AND ativo = 1
    ON CONFLICT(usuario_id) DO UPDATE SET
      ultimo_login_em = CASE WHEN excluded.ultimo_login_em >= COALESCE(usuario_atividade.ultimo_login_em, '') THEN excluded.ultimo_login_em ELSE usuario_atividade.ultimo_login_em END,
      metodo_login = CASE WHEN excluded.ultimo_login_em >= COALESCE(usuario_atividade.ultimo_login_em, '') THEN excluded.metodo_login ELSE usuario_atividade.metodo_login END,
      ultima_atividade_em = MAX(usuario_atividade.ultima_atividade_em, excluded.ultima_atividade_em)
    WHERE (excluded.ultimo_login_em IS NOT NULL AND excluded.ultimo_login_em >= COALESCE(usuario_atividade.ultimo_login_em, ''))
      OR usuario_atividade.ultima_atividade_em <= ?`)
    .bind(metodo ? instante : null, metodo, instante, usuarioId, limite).run();
}

/** Falhas de telemetria não bloqueiam login nem consultas; acesso assistido não conta para o alvo. */
export async function registrarAtividadeSegura(c, usuario, metodo = null) {
  if (!usuario || usuario.acesso_assistido) return;
  try {
    await registrarAtividade(c.env.DB, Number(usuario.sub ?? usuario.id), { metodo });
  } catch {
    console.error(JSON.stringify({ evento: 'falha_registro_atividade', request_id: c.get('requestId') ?? null }));
  }
}
