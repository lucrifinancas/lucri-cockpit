-- Registro agregado de uso humano do Cockpit; nenhum histórico anterior é inferido.
-- Instantes ISO 8601 UTC. Não armazena IP, navegador, token ou dados financeiros.
CREATE TABLE IF NOT EXISTS usuario_atividade (
  usuario_id INTEGER PRIMARY KEY REFERENCES usuarios(id) ON DELETE CASCADE,
  ultimo_login_em TEXT,
  metodo_login TEXT CHECK (metodo_login IN ('senha', 'google')),
  ultima_atividade_em TEXT NOT NULL
);
