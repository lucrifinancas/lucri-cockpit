/** Regressões visuais/funcionais. Executar via playwright-cli run-code --filename.
 * Requer a prévia fictícia em 127.0.0.1:5187; nunca acessa o Cockpit publicado.
 */
async (page) => {
  const origin='http://127.0.0.1:5187';
  const results=[],requests=[],errors=[];
  /** Falha no comportamento observável, sem depender de detalhes React. */
  const check=(condition,name)=>{if(!condition)throw new Error(name);results.push(name);};
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>requests.push(new URL(r.url())));
  await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  /** Navegação aguardando React, dados e efeitos; somente host fictício. */
  async function visit(path){await page.goto(origin+path);await page.waitForLoadState('networkidle');}
  /** Controles exclusivos da prévia em memória, fora do Worker de produção. */
  async function mode(value){await page.evaluate(async value=>{const r=await fetch('/__demo/mode?value='+value,{method:'POST'});if(!r.ok)throw new Error('Modo inválido');},value);}
  const moneyText=value=>value.replace(/\s/g,'');
  await mode('normal');
  await page.setViewportSize({width:1440,height:1000});
  await visit('/__demo/login?papel=master');
  check(await page.locator('html').getAttribute('lang')==='pt-BR','AUD-16: documento pt-BR');
  check(!await page.getByRole('combobox',{name:'Período',exact:true}).locator('option[value="todos"]').count(),'AUD-01: Todos removido');
  check(await page.getByRole('heading',{name:'Visão geral',exact:true}).isVisible(),'Home funcional');
  const revenue=page.getByRole('region',{name:'Principais receitas por categoria',exact:true});
  check(moneyText(await revenue.innerText()).includes('Categorias:R$100,00'),'AUD-03: categoria mantém total bruto100');
  check((await revenue.innerText()).includes('preservados')&&moneyText(await revenue.innerText()).includes('-R$10,00'),'AUD-03: diferença negativa explícita');
  await page.locator('.home-detalhes summary').click();
  await page.getByRole('button',{name:'Receitas de serviços',exact:true}).click();
  check(await page.getByRole('cell',{name:'R$ 60,00',exact:true}).count()===1,'AUD-03: filha60 não escalada');
  check(await page.getByRole('cell',{name:'R$ 40,00',exact:true}).count()===1,'AUD-03: filha40 não escalada');
  await page.evaluate(()=>scrollTo({top:0,behavior:'instant'}));await page.waitForTimeout(1700);
  await page.screenshot({path:'output/playwright/rodada1/home-desktop.png',fullPage:true});
  await page.getByRole('combobox',{name:'Período',exact:true}).selectOption('7d');
  await page.waitForLoadState('networkidle');
  check(await page.getByRole('combobox',{name:'Período',exact:true}).inputValue()==='7d','Período muda funcionalmente');
  await page.getByRole('combobox',{name:'Período',exact:true}).selectOption('custom');
  await page.getByRole('button',{name:/Período personalizado:/}).click();
  check(await page.getByRole('dialog').isVisible(),'Calendário personalizado abre');
  await page.getByRole('dialog').locator('[data-date="2026-11-01"]').click();
  await page.getByRole('dialog').locator('[data-date="2026-11-30"]').click();
  await page.waitForLoadState('networkidle');
  check((await page.locator('.period-range').innerText()).includes('30/11/2026'),'Calendário aplica intervalo explícito');
  const financial=requests.filter(u=>/\/api\/clientes\/\d+\/(home|entradas|saidas|despesas|caixa|dre)$/.test(u.pathname));
  check(financial.every(u=>u.searchParams.has('de')&&u.searchParams.has('ate')),'AUD-26: toda consulta emite par de datas');
  await page.setViewportSize({width:390,height:844});
  for(const path of ['/entradas','/saidas']){
    await visit(path);
    check(await page.getByRole('searchbox').count()===1,'AUD-23: busca única '+path);
    const range=await page.locator('.period-range').boundingBox();
    check(range.x>=0&&range.x+range.width<=390&&await page.locator('.period-range').evaluate(e=>e.scrollWidth<=e.clientWidth&&e.innerText.includes('01/11/2026')&&e.innerText.includes('30/11/2026')),'AUD-23: intervalo legível '+path);
    check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Sem overflow de página '+path);
    if(path==='/entradas'){
      await page.getByRole('searchbox').fill('Consultoria');
      await page.locator('.transactions-table-summary').filter({hasText:'1 registro'}).waitFor();
      check((await page.locator('.transactions-table-summary').innerText()).includes('1 registro'),'Busca funcional');
      await page.getByRole('searchbox').fill('');
      await page.evaluate(()=>scrollTo({top:0,behavior:'instant'}));await page.waitForTimeout(200);
      await page.screenshot({path:'output/playwright/rodada1/entradas-mobile.png',fullPage:true});
    }
  }
  for(const path of ['/caixa','/contas-a-pagar','/ajustes','/relatorios']){
    await visit(path);
    check(await page.getByRole('heading',{level:1}).isVisible(),'Tela funcional '+path);
    check(await page.locator('.global-search').count()===0,'Sem busca global '+path);
  }
  await page.setViewportSize({width:1440,height:1000});
  await visit('/');
  await page.getByRole('combobox',{name:'Período',exact:true}).selectOption('mes');
  await mode('comparacao-indisponivel');
  await page.reload();await page.waitForLoadState('networkidle');
  const expense=page.locator('.stat-card').filter({has:page.locator('.stat-card-label',{hasText:'Despesas'})});
  check((await expense.innerText()).includes('Comparação indisponível'),'AUD-19: erro anterior não vira basezero');
  check(moneyText(await expense.innerText()).includes('R$50,00'),'AUD-19: valor atual preservado');
  await page.screenshot({path:'output/playwright/rodada1/comparacao-indisponivel.png',fullPage:true});
  await mode('incompleta');
  await page.reload();await page.waitForLoadState('networkidle');
  check(await page.locator('.stat-card-value').count()===0,'AUD-06: sem indicadores de sucesso para parcial');
  check((await page.locator('.pending-notice').innerText()).includes('incompletos'),'AUD-06: erro explícito');
  await mode('normal');await page.getByRole('button',{name:'Tentar novamente',exact:true}).click();
  await page.waitForLoadState('networkidle');
  await page.waitForFunction(()=>document.querySelectorAll('.stat-card-value').length===6);
  check(await page.locator('.stat-card-value').count()===6,'Retry recupera coleção completa');
  await page.evaluate(()=>localStorage.setItem('lucri-dash.period','{corrompido'));
  await page.reload();await page.waitForLoadState('networkidle');
  check(await page.getByRole('heading',{name:'Visão geral',exact:true}).isVisible()&&!!await page.locator('.period-notice').count(),'AUD-15: JSON inválido não derruba Home');
  await page.evaluate(()=>localStorage.setItem('lucri-dash.period',JSON.stringify({preset:'todos'})));
  await page.reload();await page.waitForLoadState('networkidle');
  check((await page.locator('.period-notice').innerText()).includes('Todos os dados'),'AUD-01: preferência antiga recebe aviso');
  await visit('/__demo/login?papel=cliente');
  for(const path of ['/dre','/balanco']){
    const start=requests.length;
    await visit(path);
    check(await page.getByRole('heading',{name:'Relatório indisponível'}).isVisible(),'AUD-22: deep link cliente negado '+path);
    check(!requests.slice(start).some(u=>u.pathname.startsWith('/api/')&&u.pathname.endsWith(path)),'AUD-22: hook financeiro não é montado '+path);
    const status=await page.evaluate(async route=>(await fetch('/api/clientes/7'+route+'?de=2026-10-01&ate=2026-10-31')).status,path);
    check(status===403,'AUD-22: API também nega '+path);
  }
  await visit('/__demo/login?papel=master');
  const status=await page.evaluate(async()=>(await fetch('/api/admin/usuarios/3/acessar',{method:'POST'})).status);
  check(status===200,'Acesso assistido fictício inicia');
  await visit('/dre');
  check(await page.getByRole('heading',{name:'Relatório indisponível'}).isVisible(),'AUD-22: master em visão cliente negado');
  const back=await page.evaluate(async()=>(await fetch('/api/admin/voltar',{method:'POST'})).status);
  check(back===200,'Retorno ao administrador preservado');
  await visit('/');
  const browser=page.context().browser();
  const cookies=await page.context().cookies();
  const timezoneRanges=[];
  for(const timezoneId of ['UTC','Asia/Tokyo','America/Sao_Paulo']){
    const context=await browser.newContext({timezoneId,viewport:{width:1280,height:900}});
    await context.addCookies(cookies);
    const p=await context.newPage();
    await p.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    await p.clock.install({time:new Date('2026-11-01T01:00:00Z')});
    await p.goto(origin);await p.waitForLoadState('networkidle');
    timezoneRanges.push(await p.locator('.period-range').innerText());
    await context.close();
  }
  check(timezoneRanges.every(r=>r.includes('01/10/2026')&&r.includes('31/10/2026')),'AUD-26: virada civil idêntica em UTC/Tóquio/SP');
  const blocked=await browser.newContext();await blocked.addCookies(cookies);
  const b=await blocked.newPage();
  await b.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  await b.addInitScript(()=>{Storage.prototype.getItem=()=>{throw new Error('Storage fictício bloqueado');};Storage.prototype.setItem=()=>{throw new Error('Storage fictício bloqueado');};});
  await b.goto(origin);await b.waitForLoadState('networkidle');
  check(await b.getByRole('heading',{name:'Visão geral',exact:true}).isVisible(),'AUD-15: storage indisponível não derruba aplicação');
  await blocked.close();
  await mode('normal');await visit('/');
  check(errors.length===0,'Sem exceções JavaScript não tratadas');
  return {checks:results.length,results,errors,timezoneRanges};
}
