-- Adição segura: criar tabelas não muda a origem das permissões nem amplia acessos.
-- A origem só muda na importação administrativa transacional e auditada.
CREATE TABLE mcp_config (
  id INTEGER PRIMARY KEY CHECK(id=1),
  alteracao_id TEXT NOT NULL UNIQUE,
  atualizado_por INTEGER NOT NULL REFERENCES usuarios(id),
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE mcp_permissoes (
  usuario_id INTEGER PRIMARY KEY REFERENCES usuarios(id) ON DELETE CASCADE,
  habilitado INTEGER NOT NULL CHECK(habilitado IN (0,1)),
  -- Vincula a autorização à versão atual da conta no Cockpit.
  sessao_versao INTEGER NOT NULL,
  -- Revisão otimista: evita sobrescrita entre administradores.
  versao INTEGER NOT NULL CHECK(versao>=1),
  -- Carimbada no OAuth; incrementa em remoções/revogação e impede reuso de tokens antigos.
  revogacao_versao INTEGER NOT NULL DEFAULT 0 CHECK(revogacao_versao>=0),
  -- Identificador exclusivo que condiciona todos os passos de uma gravação em batch.
  alteracao_id TEXT NOT NULL UNIQUE,
  atualizado_por INTEGER NOT NULL REFERENCES usuarios(id),
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE mcp_empresas (
  usuario_id INTEGER NOT NULL REFERENCES mcp_permissoes(usuario_id) ON DELETE CASCADE,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
  PRIMARY KEY(usuario_id,cliente_id)
);
