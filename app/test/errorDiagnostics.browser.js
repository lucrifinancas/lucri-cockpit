/** Executar via playwright-cli run-code --filename; registros e servidor fictícios. */
async(page)=>{
 const origin='http://127.0.0.1:5191';const checks=[],errors=[];
 /** Valida o comportamento observável, sem depender de estado interno do React. */
 const check=(ok,label)=>{if(!ok)throw new Error(label);checks.push(label);};
 page.on('pageerror',e=>errors.push(e.message));
 const common={origem:'backend',criado_em:'2026-11-23T13:00:00Z',cliente_id:7,usuario_email:'admin@example.test',versao:'diagnostico-ficticio',operacao:'/api/clientes/:id/home',metodo:'GET',codigo:'ERRO_INTERNO',status:500};
 const diag={versao:1,origem:'resposta_conta_azul',etapa:'renovacao_token',tipo:'HTTP_PROVEDOR',status_origem:503,tentativas:1,duracao_ms:1200,codigo_oauth:'server_error',recurso:'oauth_token'};
 const rows=[
 {...common,id:1,request_id:'ref-refresh-ficticio',codigo:'CONTA_AZUL_DESCONECTADA',status:409,detalhes:{diagnostico:diag}},
 {...common,id:2,request_id:'ref-banco-ficticio',detalhes:{diagnostico:{...diag,origem:'cockpit',etapa:'salvamento_tokens',tipo:'PERSISTENCIA',status_origem:null,codigo_oauth:null}}},
 {...common,id:3,request_id:'ref-rede-ficticio',detalhes:{diagnostico:{...diag,origem:'comunicacao',etapa:'consulta_dados',tipo:'REDE',status_origem:null,codigo_oauth:null,tentativas:4}}},
 {...common,id:4,request_id:'ref-legado-ficticio',codigo:'FALHA_HISTORICO',operacao:'/tarefas/historico',detalhes:{mes:'2025-02',etapa:'consulta',causa:'REDE'}},
 {...common,id:5,request_id:'ref-parcial-ficticio',codigo:'CONTA_AZUL_RESPOSTA_INCOMPLETA',status:502,detalhes:{diagnostico:{...diag,etapa:'consulta_dados',tipo:'DADOS_INCOMPLETOS',status_origem:null,codigo_oauth:null,motivo:'PAGINA_VAZIA_ANTES_DO_TOTAL'}}},
 ];
 await page.route('**/*',route=>{
  const url=new URL(route.request().url());
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/api/registros/erros')return route.fulfill({json:{itens:rows,proximo:null}});
  return route.continue();
 });
 await page.setViewportSize({width:1440,height:1100});
 await page.goto(origin+'/__demo/login?papel=master');await page.waitForLoadState('networkidle');
 await page.goto(origin+'/ajustes?secao=registros');await page.waitForLoadState('networkidle');
 await page.locator('.records-table tbody tr').first().waitFor();
 check(await page.locator('.records-table tbody tr').count()===5,'Cinco registros fictícios renderizados');
 const row=reference=>page.locator('.records-table tbody tr').filter({hasText:reference});
 await row('ref-refresh-ficticio').locator('summary').click();
 const refresh=await row('ref-refresh-ficticio').innerText();
 check(refresh.includes('HTTP do Cockpit 409')&&refresh.includes('HTTP da Conta Azul')&&refresh.includes('503'),'HTTP do Cockpit separado da resposta do provedor');
 check(refresh.includes('Renovação do acesso')&&refresh.includes('1200 ms')&&refresh.includes('server_error'),'Etapa, duração e código permitido visíveis');
 check(refresh.includes('não determina'),'Não atribui culpa automaticamente');
 await row('ref-banco-ficticio').locator('summary').click();
 check((await row('ref-banco-ficticio').innerText()).includes('Salvamento do acesso no Cockpit'),'Falha local identificada');
 await row('ref-rede-ficticio').locator('summary').focus();await page.keyboard.press('Enter');
 check((await row('ref-rede-ficticio').innerText()).includes('não é possível atribuir'),'Falha de rede não é chamada de falha do provedor');
 check(await row('ref-legado-ficticio').locator('summary').count()===0&&(await row('ref-legado-ficticio').innerText()).includes('Sem diagnóstico detalhado'),'Legado não recebe diagnóstico inventado');
 await row('ref-parcial-ficticio').locator('summary').click();
 check((await row('ref-parcial-ficticio').innerText()).includes('Página vazia antes de completar a coleção'),'Incompletude tem motivo legível');
 await page.locator('.record-diagnostic').evaluateAll(nodes=>nodes.forEach((node,i)=>node.open=i===0));
 await page.locator('.records-panel .data-table-scroll').evaluate(e=>{e.scrollTop=0;e.scrollLeft=0;});
 await page.evaluate(()=>scrollTo({top:0,behavior:'instant'}));
 await page.screenshot({path:'output/playwright/diagnostico-20261123/desktop.png',fullPage:true});
 await page.setViewportSize({width:390,height:844});
 check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Página móvel sem overflow global');
 check(await row('ref-refresh-ficticio').locator('summary').evaluate(e=>e.getBoundingClientRect().height>=44),'Alvo de diagnóstico adequado ao toque');
 await page.locator('.records-panel .data-table-scroll').evaluate(e=>{e.scrollTop=0;e.scrollLeft=e.querySelector('tbody tr td:nth-child(3)').offsetLeft;});
 await page.screenshot({path:'output/playwright/diagnostico-20261123/mobile.png',fullPage:true});
 check(errors.length===0,'Sem exceções JavaScript não tratadas');
 return {checks:checks.length,results:checks,errors};
}
