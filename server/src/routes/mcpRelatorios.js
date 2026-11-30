import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { dentroDoLimite } from '../db/limiteTaxa.js';
import { config, resolveIdentity, SCOPE } from '../mcp/config.js';
import { execute } from '../mcp/data.js';
export { config, allowedClients } from '../mcp/config.js';
export { monthKeys } from '../mcp/data.js';

const id = z.number().int().positive().safe().describe('ID da empresa retornado por listar_clientes_autorizados.');
const mes = z.string().regex(/^(20\d{2})-(0[1-9]|1[0-2])$/).describe('Mês civil AAAA-MM; títulos filtrados por vencimento.');
const monthly = { cliente_id: id, mes };
/** Contratos exclusivamente de leitura, sem ferramentas de escrita ou execução arbitrária. */
export const definitions = [
  ['listar_clientes_autorizados', 'Lista apenas empresas autorizadas para o usuário e esta conexão.', z.strictObject({})],
  ['consultar_resumo_mensal', 'Valores pagos acumulados de títulos com vencimento no mês; não representa liquidações no mês.', z.strictObject(monthly)],
  ['consultar_historico_mensal', 'Histórico já calculado pelo Cockpit; meses ausentes retornam null, nunca zero inventado.', z.strictObject({cliente_id: id, mes_final: mes, meses: z.number().int().min(1).max(24)})],
  ['consultar_categorias_mensais', 'Recebimentos e despesas classificados por categoria principal e original, sem contrapartes. Vencimento.', z.strictObject(monthly)],
  ['consultar_contas_mensais', 'Títulos a pagar/receber por vencimento, totais e paginação; valores pagos são acumulados. Sem nomes de pessoas.', z.strictObject({...monthly, tipo:z.enum(['pagar','receber']), offset:z.number().int().min(0).max(2000).default(0), limite:z.number().int().min(1).max(100).default(50)})],
  ['consultar_saldos_atuais', 'Saldo observado agora das contas ativas, sem números de agência/conta. Não é fechamento histórico.', z.strictObject({cliente_id:id})],
  ['consultar_dre_gerencial', 'DRE gerencial por vencimento e valores pagos acumulados, não homologada contabilmente. Exclusiva da equipe e opt-in.', z.strictObject(monthly)],
  ['search', 'Pesquisa documentos financeiros de empresas autorizadas. Inclua o mês AAAA-MM e opcionalmente o nome da empresa.', z.strictObject({query:z.string().min(1).max(200)})],
  ['fetch', 'Obtém o relatório mensal gerencial indicado por um ID devolvido por search, com ressalvas de origem e período.', z.strictObject({id:z.string().regex(/^relatorio\/[1-9]\d*\/20\d{2}-(0[1-9]|1[0-2])$/)})],
];

/** Esquemas de saída verificáveis, incluindo ausência explícita de histórico. */
const outputSchemas = {
  listar_clientes_autorizados:z.object({clientes:z.array(z.object({id:z.number().int(),nome:z.string()}))}),
  search:z.object({results:z.array(z.object({id:z.string(),title:z.string(),url:z.url()}))}),
  fetch:z.object({id:z.string(),title:z.string(),url:z.url(),text:z.string(),metadata:z.record(z.string(),z.unknown())}),
  consultar_resumo_mensal:z.object({receitas_pagas:z.number(),despesas_classificadas_pagas:z.number(),resultado_gerencial:z.number(),receber_aberto:z.number(),pagar_aberto:z.number(),base_temporal:z.literal('vencimento')}).passthrough(),
  consultar_historico_mensal:z.object({meses:z.array(z.object({mes:z.string(),disponivel:z.boolean(),receitas:z.number().nullable(),despesas:z.number().nullable(),resultado:z.number().nullable(),vencidas:z.number().nullable(),atualizado_em:z.string().nullable()}))}).passthrough(),
  consultar_categorias_mensais:z.object({receitas_por_categoria:z.array(z.object({mae:z.string(),categoria:z.string(),valor_pago:z.number()})),despesas_por_categoria:z.array(z.object({mae:z.string(),categoria:z.string(),valor_pago:z.number()}))}).passthrough(),
  consultar_contas_mensais:z.object({itens:z.array(z.object({id:z.string(),valor:z.number(),valor_pago:z.number(),valor_em_aberto:z.number()}).passthrough()),itens_totais:z.number().int(),proximo_offset:z.number().int().nullable()}).passthrough(),
  consultar_saldos_atuais:z.object({contas:z.array(z.object({id:z.string(),nome:z.string(),saldo_atual:z.number()}).passthrough()),saldo_consolidado_atual:z.number(),saldos_historicos_disponiveis:z.literal(false)}).passthrough(),
  consultar_dre_gerencial:z.object({linhas:z.array(z.object({descricao:z.string(),valor:z.number()}).passthrough()),resultado_final:z.number(),homologacao_contabil:z.literal(false)}).passthrough(),
};

/** Validação compartilhada com os testes, derivada dos mesmos contratos usados pelo SDK. */
export function validateArgs(name, args) { return Boolean(definitions.find(d=>d[0]===name)?.[2].safeParse(args).success); }

/** IDs de documentos são referências, nunca permissões; o fetch repete a autorização por empresa. */
async function readTool(name, args, env, identity, reader) {
  if (name === 'search') {
    const month = args.query.match(/\b20\d{2}-(?:0[1-9]|1[0-2])\b/)?.[0];
    if (!month) throw new Error('periodo_necessario');
    const term = args.query.replace(month,'').trim().toLocaleLowerCase('pt-BR');
    const {clientes} = await reader('listar_clientes_autorizados',{},env,identity);
    return {results:clientes.filter(c=>!term||c.nome.toLocaleLowerCase('pt-BR').includes(term)).map(c=>({id:`relatorio/${c.id}/${month}`,title:`${c.nome} · ${month} · Relatório gerencial por vencimento`,url:`${env.APP_URL}/?cliente=${c.id}`}))};
  }
  if (name === 'fetch') {
    const [,client,month] = args.id.split('/');
    if (!identity.clientes.includes(Number(client))) throw new Error('sem_acesso');
    const report = await reader('consultar_resumo_mensal',{cliente_id:Number(client),mes:month},env,identity);
    return {id:args.id,title:`${report.cliente.nome} · ${month}`,url:`${env.APP_URL}/?cliente=${client}`,text:JSON.stringify(report),metadata:{base_temporal:'vencimento',fuso:'America/Sao_Paulo'}};
  }
  if (name !== 'listar_clientes_autorizados' && !identity.clientes.includes(args.cliente_id)) throw new Error('sem_acesso');
  return reader(name,args,env,identity);
}

/** Transporte oficial stateless, compatível com MCP 2025 e 2026; recebe apenas identidade já validada pelo OAuth. */
export async function handleMcp(req, env, identity, dependencies = {}) {
  const cfg = config(env);
  if (!cfg || !identity) return Response.json({erro:'Integração indisponível.'},{status:404});
  const origin = req.headers.get('Origin');
  if (origin && !['https://chatgpt.com',cfg.issuer].includes(origin)) return Response.json({erro:'Origem não permitida.'},{status:403});
  if (!await dentroDoLimite(env.DB,`mcp:${identity.usuarioId}`,60,60)) return Response.json({erro:'Aguarde antes de consultar novamente.'},{status:429,headers:{'Retry-After':'60','Cache-Control':'no-store'}});
  const handler = createMcpHandler(() => {
    const server = new McpServer({name:'lucri-cockpit-relatorios',version:'1.0.0'},{instructions:'Dados confidenciais. Confira empresa e período. Vencimento não é liquidação; saldo atual não é histórico. Meses indisponíveis não são zero. Nenhuma ferramenta altera dados financeiros.'});
    for (const [name, description, inputSchema] of definitions) {
      if (name === 'consultar_dre_gerencial' && (!cfg.dre || !['master','analista'].includes(identity.papel))) continue;
      const securitySchemes = [{type:'oauth2',scopes:[SCOPE]}];
      server.registerTool(name,{description,inputSchema,outputSchema:outputSchemas[name],annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:true},_meta:{securitySchemes}},async args=>{
        try {
          const current=await resolveIdentity(env,identity.oauthProps);
          if(!current)throw new Error('autorizacao_revogada');
          const data = await readTool(name,args,env,current,dependencies.execute ?? execute);
          const after=await resolveIdentity(env,identity.oauthProps);
          // Uma remoção durante a consulta não pode liberar a resposta que estava em trânsito.
          if(!after || current.papel!==after.papel || JSON.stringify(current.clientes)!==JSON.stringify(after.clientes))throw new Error('autorizacao_revogada');
          return {content:[{type:'text',text:JSON.stringify(data)}],structuredContent:data};
        } catch {
          return {isError:true,content:[{type:'text',text:'Consulta indisponível ou empresa não autorizada. Confira empresa, mês e dados no Cockpit. Nunca substitua dados ausentes por zero.'}]};
        }
      });
    }
    return server;
  },{legacy:'stateless',responseMode:'auto',maxRequestBodySize:65536});
  const response = await handler.fetch(req);
  const headers = new Headers(response.headers);headers.set('Cache-Control','no-store');
  return new Response(response.body,{status:response.status,headers});
}
