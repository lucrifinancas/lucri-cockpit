# MCP privado — revisão e publicação preparada

Estado em 29/11/2026: Worker publicado e verificações externas aprovadas;
validação autenticada na conta ChatGPT Pro **pendente**.
Piloto solicitado: projeto RELATÓRIOS MENSAIS, cliente Alandria.
Não houve consulta a dados financeiros reais. Código e configuração versionados
na branch feat/chatgpt-relatorios-mcp; publicação expressamente autorizada.

A evolução administrativa foi implementada localmente; consulte
[MCP-PERMISSOES.md](MCP-PERMISSOES.md) para uso, migração e consentimento.

## Compatibilidade e uso

O ChatGPT Pro admite MCP personalizado para leitura/fetch.
Foram incluídas as ferramentas `search` e `fetch`, além das consultas financeiras.
A compatibilidade de protocolo foi testada com o cliente oficial MCP,
incluindo negociação legada 2025-11-25; a conexão real no Pro ainda não foi testada.

Fonte: [conectar MCP no ChatGPT](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt).
OAuth segue [autenticação dos plugins OpenAI](https://developers.openai.com/plugins/build/auth)
e usa [Workers OAuth Provider](https://github.com/cloudflare/workers-oauth-provider).

No ChatGPT web, abrir Plugins, botão +, Add custom MCP server.
Informar o nome Lucri Cockpit — Alandria,
selecionar OAuth e informar a URL abaixo. O cadastro dinâmico fornece a identidade
OAuth; não usar tokens da Conta Azul nem a senha do Cockpit nesses campos.
Entrar no Cockpit quando solicitado, retornar ao consentimento e selecionar
somente Alandria. Conferir o callback exato mostrado pelo ChatGPT.
Usar a integração numa conversa do projeto RELATÓRIOS MENSAIS e pedir
primeiro a lista de empresas autorizadas, depois o relatório de um mês.
A localização exata dos controles depende da interface habilitada na conta Pro.

URL definitiva publicada:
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

## Publicação executada e roteiro de operação

A autorização recebida permite publicar e configurar o KV, mantendo a DRE
desativada. A primeira consulta financeira real exige autorização adicional.
A autorização oficial de KV/D1 foi renovada pelo usuário. A consulta cadastral
confirmou somente os IDs do piloto, sem dados financeiros: nenhuma linha escrita.
O vínculo privado concede um usuário e uma empresa; DRE permanece false.
KV dedicado criado, Worker publicado e nove verificações HTTP aprovadas.
Versão ativa: 28dfa1b4-2855-4cdd-b87f-e8c7ec4aacb9. Código: a80f8e9.
A sequência abaixo registra a configuração aplicada e os próximos testes.

1. Confirmar o usuário do Cockpit pelo e-mail e os IDs cadastrais do usuário e
   da Alandria, sem ler dados financeiros. Conferir sua versão de sessão atual.
2. Criar namespace Cloudflare KV dedicado e associar binding OAUTH_KV.
   Executado com autorização explícita. Pode exigir nova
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
  Runtime Cloudflare validado nas rotas públicas após deploy; chamada MCP
  autenticada na conta Pro continua pendente.
- mado indisponível: este Markdown foi revisado manualmente, sem lint automatizado.

Logs de verificação ficam em output/mcp-review; sem credenciais ou dados reais.
Testes aprovados não provam segurança completa. A integração não está concluída
até a consulta autenticada e autorizada no ambiente publicado e no ChatGPT Pro.

## Primeiro uso sem consulta financeira

Conectar com OAuth/cadastro dinâmico, sem informar credenciais da Conta Azul.
Se o formulário permitir, deixar client ID e client secret vazios para DCR.
Usar a conta do Cockpit já autorizada e selecionar somente Alandria.
Se o ChatGPT mostrar um callback distinto, registrar o endereço exato antes
de continuar; nenhum callback externo é liberado genericamente.

No projeto RELATÓRIOS MENSAIS, selecionar o plugin e solicitar apenas:
“Liste as empresas autorizadas, sem consultar indicadores ou relatórios financeiros.”
Resultado esperado: somente Alandria. A primeira consulta financeira real
aguarda autorização específica do usuário e escolha do mês.

Pós-publicação: saúde e descobertas 200; token ausente/inválido, API sem sessão
e consentimento sem sessão 401; origem indevida 403; callback indevido 400.
Secrets existentes e cron preservados. Frontend idêntico à base publicada.
Taplo e mado indisponíveis; TOML validado pelo Wrangler e Markdown revisado manualmente.


## Atualização publicada: origem e redirecionamento do consentimento

Reprodução em Chrome real, com frontend React, servidor OAuth e cadastros
fictícios em HTTPS e sites diferentes: login bem-sucedido, cookie presente,
POST do consentimento com Origin null e resposta 403 antes da correção.
A política no-referrer da própria tela causava a origem opaca no formulário.
Alterada somente essa tela para Referrer-Policy same-origin; Origin null
continua recusado tanto no MCP quanto na API normal.

O navegador revelou também que form-action self bloqueava o redirecionamento
após o POST. A CSP do consentimento inclui agora somente seu callback exato,
previamente validado na allowlist; as demais páginas continuam restritas a self.
Não houve mudança em csrf.js, origem.js, cookies, grants, DRE ou infraestrutura.

Depois: POST com origem canônica, resposta 302, troca PKCE 200 e consulta MCP
200 contendo somente a empresa fictícia autorizada. O navegador chegou ao
callback do ChatGPT sem erro CSP e sem Referer. O ChatGPT recusou o código
sintético, esperado fora de um pedido real da conta Pro; não representa
validação autenticada daquela conta. Erros iniciais do capturador SSE e da
interceptação da CLI foram isolados ao fixture e não ao Worker.
Cookie de sessão observado: HttpOnly, Secure e SameSite=None. Cookie de
consentimento: HttpOnly, Secure e SameSite=Lax. Nenhum valor foi registrado.

Validação: 287 testes aprovados, incluindo três regressões novas; lint limpo;
bundle Worker em dry-run; npm audit sem vulnerabilidades conhecidas.
Evidências: output/mcp-origin-fix e output/playwright/mcp-origin.
Servidor de reprodução manual: server/dev/mcp-browser-fixture.mjs; usa
certificados efêmeros e build do frontend com VITE_API_URL local.
Atualização publicada com autorização explícita. Versão ativa da correção:
a7cf89cf-634f-4968-b546-4a3569759e61, código a36f920. Onze verificações HTTP
de produção aprovadas, incluindo a nova política same-origin e a recusa de
Origin null na API e no OAuth. Secret de vínculos e KV preservados; DRE false.
Rollback desta atualização: 28dfa1b4-2855-4cdd-b87f-e8c7ec4aacb9, preservando
OAUTH_KV. Conexão final da conta Pro aguarda nova tentativa pelo usuário.
Markdown revisado manualmente; mado indisponível.
