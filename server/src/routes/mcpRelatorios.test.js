import test from 'node:test';
import assert from 'node:assert/strict';
import { config, allowedClients, monthKeys, validateArgs } from './mcpRelatorios.js';

const env={MCP_ENABLED:'true',DB:{},OAUTH_KV:{},MCP_RESOURCE_URL:'https://mcp.example.test/mcp',MCP_GRANTS_JSON:JSON.stringify([{usuario_id:1,sessao_versao:1,clientes:[7,8]}])};
test('opt-in e configuração inválida falham fechados',()=>{
 assert.equal(config({}),null);assert.deepEqual(config({...env,MCP_GRANTS_JSON:'[]'}).grants,[]);assert.equal(config({...env,MCP_RESOURCE_URL:'http://mcp.example.test/mcp'}),null);assert.ok(config(env));
});
test('acesso depende de vínculo explícito, conta ativa, papel e versão',()=>{
 const grant=config(env).grants[0],user={id:1,ativo:1,sessao_versao:1,papel:'analista'};
 assert.deepEqual(allowedClients(grant,user),[7,8]);assert.deepEqual(allowedClients(grant,{...user,papel:'cliente',cliente_id:7}),[7]);assert.deepEqual(allowedClients(grant,{...user,ativo:0}),[]);assert.deepEqual(allowedClients(grant,{...user,sessao_versao:2}),[]);
});
test('validação de períodos/IDs e meses ausentes conserva contrato',()=>{
 assert.equal(validateArgs('consultar_resumo_mensal',{cliente_id:'7',mes:'2026-10'}),false);assert.equal(validateArgs('consultar_resumo_mensal',{cliente_id:7,mes:'2026-13'}),false);assert.equal(validateArgs('consultar_resumo_mensal',{cliente_id:7,mes:'2026-10',extra:1}),false);assert.deepEqual(monthKeys('2026-01',3),['2025-11','2025-12','2026-01']);
});
