# MCP privado — revisão e publicação preparada

Estado em 29/11/2026: implementação e testes locais concluídos;
publicação e validação na conta ChatGPT Pro **pendentes**.
Piloto solicitado: projeto RELATÓRIOS MENSAIS, cliente Alandria.
Não houve consulta a dados financeiros reais, commit, push ou deploy.

## Compatibilidade e uso

O ChatGPT Pro admite MCP personalizado para leitura/fetch.
Foram incluídas as ferramentas `search` e `fetch`, além das consultas financeiras.
A compatibilidade de protocolo foi testada com o cliente oficial MCP,
incluindo negociação legada 2025-11-25; a conexão real no Pro ainda não foi testada.

Fonte: [conectar MCP no ChatGPT](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt).
OAuth segue [autenticação dos plugins OpenAI](https://developers.openai.com/plugins/build/auth)
e usa [Workers OAuth Provider](https://github.com/cloudflare/workers-oauth-provider).

Após publicação aprovada, adicionar um MCP personalizado no ChatGPT,
selecionar OAuth e informar a URL abaixo. O cadastro dinâmico fornece a identidade
OAuth; não usar tokens da Conta Azul nem a senha do Cockpit nesses campos.
Entrar no Cockpit quando solicitado, retornar ao consentimento e selecionar
somente Alandria. Conferir o callback exato mostrado pelo ChatGPT.
Usar a integração numa conversa do projeto RELATÓRIOS MENSAIS e pedir
primeiro a lista de empresas autorizadas, depois o relatório de um mês.
A localização exata dos controles depende da interface habilitada na conta Pro.

URL planejada, ainda não habilitada:
`https://lucri-cockpit-server.lucrifinancas-54e.workers.dev/mcp`.

## Escopo dos dados

| Ferramenta | Dados e limites |
| --- | --- |
| listar_clientes_autorizados | Apenas empresas concedidas e selecionadas |
| consultar_resumo_mensal | Receitas pagas, despesas classificadas, resultado gerencial e pendências |
| consultar_historico_mensal | Histórico já calculado; meses ausentes retornam null e disponível falso |
| consultar_categorias_mensais | Agregação de receitas/despesas, sem ajuste proporcional |
| consultar_contas_mensais | Pagar ou receber, paginação e integridade explícitas |
| consultar_saldos_atuais | Saldos atuais, sem agência/número de conta |
| search / fetch | Descoberta de relatórios mensais autorizados e recuperação do resumo |
| consultar_dre_gerencial | Oculta por padrão; opt-in e papel interno obrigatórios |

O período é por **vencimento**, não por liquidação efetiva ou competência.
Valores pagos/em aberto refletem a consulta/recálculo, sem fotografia imutável do fechamento.
Somente a primeira categoria do título é usada pela base existente.
Não há saldos bancários históricos. Resultado gerencial não é DRE contábil.
Dados incompletos não são convertidos em totais corretos ou meses zerados.
O conector não gera nem agenda PDFs automaticamente.

## Revisão de segurança

Problemas da branch original corrigidos:

- OAuth dependia de placeholders e mocks: substituído por authorization server
  com descoberta, PKCE S256, consentimento vinculado ao navegador e cadastro dinâmico.
- A identidade não era exercitada de ponta a ponta nos testes: agora login,
  consentimento, troca de código, refresh e consulta passam pela implementação real.
- Cobertura financeira limitada: acrescentadas contas pagáveis/recebíveis e saldos
  atuais, com ressalvas e saída estruturada validada pelo SDK.
- Dependências vulneráveis encontradas durante a instalação: versões corrigidas
  de Hono e Wrangler; auditoria final do servidor com zero avisos conhecidos.

Controles: escopo relatorios:read; callback HTTPS exato da OpenAI;
nenhum tenant por padrão; grant explícito por usuário/versão de sessão/empresa;
seleção humana sem empresas pré-marcadas; revalidação de conta e permissões em
cada chamada e refresh; sessão assistida recusada; tokens do ERP não aceitos;
CSP e escape no consentimento; limites e corpos máximos; erros sem segredos.
Tokens de acesso duram 15 minutos e refresh até sete dias, sob as regras do provider.
Remoção do vínculo, bloqueio ou mudança de versão da sessão invalidam o acesso.

Evidências principais: server/src/mcp/config.js, oauth.js, data.js;
server/src/routes/mcpRelatorios.js; server/test/mcp-oauth.test.js.
Somente leitura refere-se aos dados financeiros: OAuth/KV, contadores de limite
e renovação operacional da conexão existente podem gravar metadados.
Não há ferramenta para alterar títulos, categorias, usuários ou integrações.

## Publicação: autorizada para o piloto, execução em andamento

A autorização recebida permite publicar e configurar o KV, mantendo a DRE
desativada. A primeira consulta financeira real exige autorização adicional.
O Cloudflare requer nova autorização OAuth de KV/D1; a sessão anterior
não dispõe desses escopos (consulta cadastral recusada com código 7403).

1. Confirmar o usuário do Cockpit pelo e-mail e os IDs cadastrais do usuário e
   da Alandria, sem ler dados financeiros. Conferir sua versão de sessão atual.
2. Criar namespace Cloudflare KV dedicado e associar binding OAUTH_KV.
   Isso altera infraestrutura e ainda não foi executado. Pode exigir nova
   autorização de escopos do Wrangler; não enviar tokens por conversa.
3. Configurar MCP_ENABLED=true, MCP_RESOURCE_URL com a URL canônica e
   MCP_GRANTS_JSON com um único usuário e um único cliente no piloto.
   Formato: lista de objetos com usuario_id, sessao_versao e clientes.
   IDs fictícios dos testes nunca devem ser usados em produção.
4. Manter MCP_DRE_ENABLED ausente/false. Se necessário, configurar
   MCP_REDIRECT_URIS_JSON com o callback exato permitido mostrado no ChatGPT.
   O padrão é https://chatgpt.com/connector_platform_oauth_redirect.
5. Publicar somente o Worker revisado, sem migrações D1 ou alterações de
   credenciais/OAuth da Conta Azul. Conferir versão ativa antes de publicar.
6. Testar descoberta/401, conexão Pro, lista contendo apenas Alandria,
   consulta mensal autorizada e recusa de tenant distinto. Consulta financeira
   real depende de autorização específica do piloto.

O MCP permanece fechado sem configuração válida. Para rollback imediato,
desabilitar MCP_ENABLED; as rotas normais continuam atendidas.
Se houver regressão do Worker, restaurar a versão anterior confirmada no painel.
A referência publicada registrada é 237fd7fa-f693-4b95-874e-fbc8b905ae82,
mas deve ser reconferida na execução. Não apagar KV antes da revogação/expiração.

No futuro corporativo, conceder vínculos individuais à equipe; não compartilhar
contas ou tokens. As mesmas regras de isolamento e revogação continuam aplicáveis.

## Preservação e validação

O checkout isolado contém os quatro commits da branch solicitada, mais a base
exata da versão publicada em 27/11 preservada no artefato local. Isso evita
publicar uma branch antiga por cima das correções existentes do Cockpit.
As numerosas diferenças contra Git incluem essa base já publicada;
output/mcp-review/baseline.json permite separar as novas alterações MCP.
O diretório original, com alterações locais do usuário, foi preservado.

- 284 testes passaram: 271 da base preservada e 13 da integração MCP.
- Fluxo local com cliente oficial, OAuth público e confidencial, PKCE,
  refresh, revogação por permissões, CSRF, callback, tenant, tamanho e DRE.
- Banco SQLite em memória, KV simulado e respostas Conta Azul fictícias.
  Somente a classe-base cloudflare:workers é adaptada nos testes Node;
  OAuth/criptografia/SDK não são substituídos por mocks.
- Bundle Worker em dry-run e frontend Vite gerados sem publicação.
  O frontend conserva o aviso preexistente de chunk maior que 500 kB.
- npm audit do servidor: zero vulnerabilidades conhecidas.
- Runtime nativo workerd não executou: macOS 12.6 é inferior ao mínimo 13.5.
  Validação Cloudflare e conta Pro reais continuam obrigatórias.
- mado indisponível: este Markdown foi revisado manualmente, sem lint automatizado.

Logs de verificação ficam em output/mcp-review; sem credenciais ou dados reais.
Testes aprovados não provam segurança completa. A integração não está concluída
até a consulta autenticada e autorizada no ambiente publicado e no ChatGPT Pro.
