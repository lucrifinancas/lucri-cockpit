# Permissões do ChatGPT na Central de Acessos

Publicado com autorização do usuário: migração 0018, Worker e frontend.
A importação dos vínculos atuais é feita pelo administrador no botão da Central.
Nenhuma consulta financeira real foi feita nesta etapa.
A conferência cadastral encontrou 5 clientes; os demais ainda serão cadastrados,
conforme informado pelo usuário. A interface foi validada com 28 cadastros fictícios.

## Uso administrativo

Ajustes → Central de acessos → Acesso ao ChatGPT.

1. Importar permissões atuais, preservando a configuração da Alandria.
2. Selecionar a pessoa autorizada, inclusive o próprio administrador.
3. Ativar a integração e selecionar empresas individualmente ou em lote.
4. Salvar permissões. Revogar acesso bloqueia todas as conexões MCP anteriores.

A lista vem de clientes cadastrados no D1. Selecionar todas grava os IDs atuais,
sem incluir automaticamente empresas futuras. Clientes finais ficam limitados
à própria empresa; contas desativadas não recebem novas autorizações.

## OAuth e segurança

O MCP continua exclusivamente de leitura. Alterações de permissões acontecem
somente na API administrativa, com cookie de sessão master, CSRF e origem do
Cockpit. Um token OAuth válido não dá acesso administrativo.

Cada consulta revalida conta ativa, papel, versão de sessão, empresas autorizadas,
empresas consentidas e versão de revogação, antes da execução e antes da resposta.
Não há cache de permissões. As consultas D1 usam a instância principal, sem
Sessions API de réplicas.

Adicionar empresas não amplia tokens existentes: é preciso reconectar e
selecionar as empresas no consentimento. Para o mesmo cliente OAuth, um novo
consentimento substitui a concessão anterior, conforme comportamento do provider.
Remoções incrementam a versão de revogação, invalidando access/refresh tokens
antigos e consentimentos abertos. Reativar um usuário não ressuscita esses tokens.
Alterações na versão da conta do Cockpit exigem salvar as permissões novamente.

Permissões e auditoria usam o mesmo batch transacional. Revisão otimista impede
sobrescrita entre administradores. Falha na auditoria desfaz o batch inteiro.
Contrato confirmado na [documentação D1](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch).
O histórico da Central registra ator, usuário, request ID, antes/depois e IDs
adicionados/removidos. Nenhum segredo ou dado financeiro entra nessa auditoria.
DRE permanece desativada; credenciais e conexões Conta Azul não foram alteradas.

## Migração e publicação

A migração 0018 cria apenas mcp_config, mcp_permissoes e mcp_empresas.
Criar as tabelas não muda a autoridade das permissões. Antes da importação,
o MCP continua usando MCP_GRANTS_JSON, inclusive para OAuth já conectado.

A importação pelo administrador copia todos os vínculos válidos e ativa o
banco na mesma transação auditada. Versão inicial de revogação zero preserva
as concessões antigas, que ainda não carregam esse campo. Repetir a importação
não reativa vínculos nem duplica auditoria. Após ativar o banco, não existe
fallback para o secret, mesmo se o vínculo for revogado ou inexistente.

Etapas 1–3 executadas; etapas 4–5 são ações do administrador pela Central.
Worker: 677fd6aa-aef7-401d-95c3-1d23bd1bdfb0. Código: 2e7a997.
Frontend: https://9b4cc11c.lucri-cockpit.pages.dev, publicado em produção.
Na validação pós-publicação, o gerenciamento ainda não havia sido importado;
a conexão MCP existente permaneceu autenticada e retornou somente Alandria.
Dez verificações HTTP/estáticas de produção passaram, incluindo bloqueios
administrativos, origem null e a versão nova no domínio oficial.

Ordem de publicação:

1. Conferir versão ativa do Worker e preparar cópia do bundle compatível.
2. Aplicar somente 0018 com o diretório isolado preparado em
   output/mcp-admin-release/wrangler-migration.jsonc. O histórico remoto mostra
   scripts antigos como pendentes embora suas tabelas existam; não executar
   migrations apply com o diretório completo. O comando list do Wrangler usa
   CREATE TABLE IF NOT EXISTS para o controle de migrações, sem aplicar scripts.
3. Publicar Worker e frontend revisados, preservando secrets, KV e cron.
4. O administrador importa os vínculos pela Central. Conferir modo banco e
   preservação da Alandria com listagem cadastral autenticada, sem finanças.
5. O administrador seleciona as empresas desejadas para seu usuário e salva.
6. Reconectar ChatGPT para o novo consentimento; consulta financeira real
   continua dependendo de autorização específica.
7. Após validar o corte, remover o secret legado é uma medida de limpeza,
   não uma autorização para restaurar versões antigas do Worker.

Rollback: antes de ativar o banco, a versão anterior do piloto pode ser
restaurada. Depois da ativação, usar somente código compatível com a autoridade
D1; não restaurar uma versão antiga que confia no secret, pois poderia ignorar
revogações. Em emergência, desabilitar MCP_ENABLED na versão compatível,
preservar todas as tabelas/KV e corrigir adiante. O frontend pode ser revertido
separadamente sem apagar vínculos. Não descartar tabelas para fazer rollback.

## Validação

- 301 testes aprovados, com 14 novos cenários administrativos de segurança.
- OAuth/PKCE real local, migração preservando concessão, mesmo cliente OAuth,
  reconsentimento, revogação, sessão, cliente final, CSRF e token sem poder de escrita.
- Conflitos simultâneos, rollback de auditoria, indisponibilidade D1 e revogação
  durante consulta não permitem retorno de dados não autorizados.
- Chrome com frontend real em HTTPS, 28 empresas fictícias: importação,
  seleção total/individual, desmarcação, salvamento e revogação aprovados.
- Viewports 1280 e 390 px sem overflow horizontal; alvos de toque de 44 px.
- Lint, detector visual, build Vite e bundle Worker em dry-run aprovados.
- Vite mantém aviso preexistente de chunk acima de 500 kB.
- Testes Node adaptam a classe-base cloudflare:workers; runtime nativo local
  continua indisponível neste macOS. Migração e leitura cadastral autenticada validadas no Cloudflare após publicar;
  alterações administrativas reais aguardam ação do usuário na Central.
- Evidências locais em output/mcp-admin-release. Testes não provam segurança completa.

Markdown revisado manualmente; mado indisponível. Nenhuma dependência nova.
