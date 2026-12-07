import { registrarAtividadeSegura } from '../db/atividadeUsuarios.js';

/** Conta apenas respostas autorizadas do Cockpit; jobs, erros, OAuth MCP e suporte assistido não contam. */
export async function observarAtividade(c, next) {
  await next();
  if (c.res.status >= 200 && c.res.status < 400 && c.req.path !== '/api/registros/erros') {
    await registrarAtividadeSegura(c, c.get('usuario'));
  }
}
