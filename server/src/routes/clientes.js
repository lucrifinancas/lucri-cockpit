import { validarLigacoes, conferirCatalogo, importarLigacoes } from '../db/importarCategorias.js';
import { contextoAuditoria } from '../utils/observabilidade.js';
import { pdfDisposition } from "../utils/pdfResponse.js";
import { Hono } from "hono";
import { exigirPapel, exigirLeituraCliente } from "../auth/guard.js";
import { criarCliente, listarClientes, buscarClientePorId } from "../db/clientes.js";
import { criarUsuarioCliente, buscarUsuarioPorEmail, listarUsuariosDoCliente } from "../db/usuarios.js";
import { criarHashSenha } from "../auth/senha.js";
import { salvarCategoriasDespesa, listarMaesPorCategoria, listarOverridesDespesa } from "../db/categoriaDespesa.js";
import { listarNomesPai, salvarNomesPai } from "../db/categoriaPaiNome.js";
import { listarMaes, criarMae, removerMae, listarMaesContasPagar, salvarMaesContasPagar } from "../db/categoriaMae.js";
import {
  listarMaesReceita,
  criarMaeReceita,
  removerMaeReceita,
  listarMaesPorCategoriaReceita,
  salvarCategoriasReceita,
} from "../db/categoriaReceita.js";
import { listarConvites, criarConvite, removerConvite } from "../db/convites.js";
import { listarRelatorios, criarRelatorio, buscarRelatorio, apagarRelatorio } from "../db/relatorios.js";
import { obterAccessTokenValido } from "../contaazul/tokenManager.js";
import { buscarCategorias } from "../contaazul/api.js";

const RELATORIO_TAMANHO_MAXIMO_BYTES = 20 * 1024 * 1024; // 20 MB
const ASSINATURA_PDF = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"

function ehPdf(bytes) {
  return ASSINATURA_PDF.every((byte, i) => bytes[i] === byte);
}

export const clientesRoutes = new Hono();


clientesRoutes.get("/", exigirPapel("master", "analista"), async (c) => {
  const clientes = await listarClientes(c.env.DB);
  return c.json(clientes);
});

// Identidade da empresa: somente ID e nome, sem dados de integração.
clientesRoutes.get("/:id", exigirLeituraCliente("id"), async (c) => {
  const cliente = await buscarClientePorId(c.env.DB, Number(c.req.param("id")));
  if (!cliente) return c.json({ erro: "Cliente não encontrado." }, 404);
  return c.json({ id: cliente.id, nome: cliente.nome });
});

clientesRoutes.post("/", exigirPapel("master"), async (c) => {
  const { nome } = await c.req.json();
  if (!nome) {
    return c.json({ erro: "Nome é obrigatório." }, 400);
  }
  const cliente = await criarCliente(c.env.DB, nome);
  return c.json(cliente, 201);
});

// Cria o login do cliente (papel "cliente"), pra ele acessar o próprio
// dashboard. Só master — mesma regra já aplicada no front.
clientesRoutes.post("/:id/login", exigirPapel("master"), async (c) => {
  const clienteId = Number(c.req.param("id"));
  const { email, senha } = await c.req.json();

  if (!email || !senha) {
    return c.json({ erro: "E-mail e senha são obrigatórios." }, 400);
  }
  if (senha.length < 8) {
    return c.json({ erro: "A senha precisa ter pelo menos 8 caracteres." }, 400);
  }

  const cliente = await buscarClientePorId(c.env.DB, clienteId);
  if (!cliente) {
    return c.json({ erro: "Cliente não encontrado." }, 404);
  }

  const jaExiste = await buscarUsuarioPorEmail(c.env.DB, email);
  if (jaExiste) {
    return c.json({ erro: "Já existe um usuário com esse e-mail." }, 409);
  }

  const senhaHash = await criarHashSenha(senha);
  const usuario = await criarUsuarioCliente(c.env.DB, clienteId, email, senhaHash);

  return c.json(usuario, 201);
});

// Lista o plano de contas do cliente. `is_despesa` é o valor EFETIVO (conta
// como despesa nos relatórios ou não): automático (tipo=DESPESA do Conta
// Azul) por padrão, ou o override do master quando existir (`overridden`
// avisa o front que esse valor foi escolhido manualmente, não é o
// automático — ver utils/despesas.js pra mesma regra usada no cálculo real).
clientesRoutes.get("/:id/categorias", exigirPapel("master", "analista"), async (c) => {
  const clienteId = Number(c.req.param("id"));

  const accessToken = await obterAccessTokenValido(c.env.DB, c.env, clienteId);
  if (!accessToken) {
    return c.json({ erro: "Cliente ainda não conectou o Conta Azul." }, 404);
  }

  const [categorias, marcadas, overridesDespesa, maesReceita] = await Promise.all([
    buscarCategorias(accessToken),
    listarMaesPorCategoria(c.env.DB, clienteId),
    listarOverridesDespesa(c.env.DB, clienteId),
    listarMaesPorCategoriaReceita(c.env.DB, clienteId),
  ]);

  return c.json(
    categorias.itens.map((cat) => {
      const override = overridesDespesa.get(cat.id);
      return {
        id: cat.id,
        nome: cat.nome,
        tipo: cat.tipo,
        is_despesa: override !== undefined ? override : cat.tipo === "DESPESA",
        overridden: override !== undefined,
        mae_id: marcadas.get(cat.id)?.mae_id ?? null,
        mae_receita_id: maesReceita.get(cat.id)?.mae_id ?? null,
        pai_id: cat.categoria_pai ?? null,
      };
    })
  );
});

/** Importa apenas vínculos selecionados, validando o catálogo do tenant e mantendo os existentes. */
clientesRoutes.post('/:id/categorias/importar', exigirPapel('master'), async c => {
  const clienteId = Number(c.req.param('id'));
  if (!Number.isSafeInteger(clienteId) || clienteId <= 0) return c.json({ erro: 'Empresa inválida.' }, 400);
  if (!await buscarClientePorId(c.env.DB, clienteId)) return c.json({ erro: 'Empresa não encontrada.' }, 404);
  const text = await c.req.text();
  if (new TextEncoder().encode(text).length > 100_000) return c.json({ erro: 'A seleção de categorias excede o limite.' }, 413);
  let payload;
  try { payload = JSON.parse(text); } catch { return c.json({ erro: 'JSON inválido.' }, 400); }
  if (!validarLigacoes(payload?.ligacoes)) return c.json({ erro: 'Selecione de 1 a 200 ligações válidas, sem categorias repetidas.' }, 400);
  const token = await obterAccessTokenValido(c.env.DB, c.env, clienteId);
  if (!token) return c.json({ erro: 'Conecte o Conta Azul desta empresa para conferir as categorias.' }, 409);
  const catalogo = await buscarCategorias(token);
  if (!conferirCatalogo(payload.ligacoes, catalogo.itens)) return c.json({ erro: 'As categorias mudaram ou não pertencem a esta empresa. Carregue o arquivo novamente e confira a prévia.' }, 409);
  try {
    return c.json(await importarLigacoes(c.env.DB, clienteId, payload.ligacoes, contextoAuditoria(c)));
  } catch (error) {
    if (error.status === 409) return c.json({ erro: error.message }, 409);
    throw error;
  }
});

// Salva os overrides de "conta como despesa?" — só as categorias onde o
// master escolheu diferente do automático (tipo=DESPESA), ver
// utils/despesas.js. Só master.
clientesRoutes.put("/:id/categorias/despesas", exigirPapel("master"), async (c) => {
  const clienteId = Number(c.req.param("id"));
  const { categorias } = await c.req.json();

  if (!Array.isArray(categorias)) {
    return c.json({ erro: "Campo 'categorias' precisa ser uma lista." }, 400);
  }

  // Cada categoria pode vir com `mae_id` (uma mãe do cliente, ver /maes).
  const maesDoCliente = new Set((await listarMaes(c.env.DB, clienteId)).map((mae) => mae.id));
  if (categorias.some((cat) => cat.mae_id != null && !maesDoCliente.has(cat.mae_id))) {
    return c.json({ erro: "mae_id não pertence a esse cliente." }, 400);
  }

  await salvarCategoriasDespesa(c.env.DB, clienteId, categorias, contextoAuditoria(c));
  return c.json({ ok: true });
});

// Salva a mãe de cada receita (lista separada das despesas, ver
// db/categoriaReceita.js). Só vêm as receitas com mãe. Só master.
clientesRoutes.put("/:id/categorias/receitas", exigirPapel("master"), async (c) => {
  const clienteId = Number(c.req.param("id"));
  const { categorias } = await c.req.json();

  if (!Array.isArray(categorias)) {
    return c.json({ erro: "Campo 'categorias' precisa ser uma lista." }, 400);
  }

  const maesDoCliente = new Set((await listarMaesReceita(c.env.DB, clienteId)).map((mae) => mae.id));
  if (categorias.some((cat) => !cat.categoria_id || !cat.categoria_nome || !maesDoCliente.has(cat.mae_id))) {
    return c.json({ erro: "Cada receita precisa de categoria_id, categoria_nome e uma mae_id desse cliente." }, 400);
  }

  await salvarCategoriasReceita(c.env.DB, clienteId, categorias, contextoAuditoria(c));
  return c.json({ ok: true });
});

// Lista as categorias-pai encontradas no plano de contas do cliente — a API
// do Conta Azul não devolve o nome delas (limitação confirmada pelo
// suporte), só o ID dentro de cada categoria filha. Aqui devolvemos cada
// categoria-pai com o nome já cadastrado (se houver) e uma amostra das
// categorias filhas, pra o master conseguir identificar qual é qual
// olhando a tela do próprio Conta Azul.
clientesRoutes.get("/:id/categorias-pai", exigirPapel("master", "analista"), async (c) => {
  const clienteId = Number(c.req.param("id"));

  const accessToken = await obterAccessTokenValido(c.env.DB, c.env, clienteId);
  if (!accessToken) {
    return c.json({ erro: "Cliente ainda não conectou o Conta Azul." }, 404);
  }

  const [categorias, nomesPai] = await Promise.all([
    buscarCategorias(accessToken),
    listarNomesPai(c.env.DB, clienteId),
  ]);

  const filhasPorPai = new Map();
  for (const cat of categorias.itens) {
    if (!cat.categoria_pai) continue;
    if (!filhasPorPai.has(cat.categoria_pai)) filhasPorPai.set(cat.categoria_pai, []);
    filhasPorPai.get(cat.categoria_pai).push(cat.nome);
  }

  const paisOrdenados = [...filhasPorPai.entries()].map(([paiId, filhas]) => ({
    categoria_pai_id: paiId,
    nome: nomesPai.get(paiId) ?? null,
    categorias_filhas: filhas,
  }));

  return c.json(paisOrdenados);
});

// Salva o nome de uma ou mais categorias-pai — só master.
clientesRoutes.put("/:id/categorias-pai", exigirPapel("master"), async (c) => {
  const clienteId = Number(c.req.param("id"));
  const { categorias_pai } = await c.req.json();

  if (!Array.isArray(categorias_pai)) {
    return c.json({ erro: "Campo 'categorias_pai' precisa ser uma lista." }, 400);
  }

  await salvarNomesPai(c.env.DB, clienteId, categorias_pai, contextoAuditoria(c));
  return c.json({ ok: true });
});

// Lista de categorias-mãe do cliente (nomes cadastrados pra escolher em cada
// grupo do Conta Azul). Cada cliente tem as suas.
clientesRoutes.get("/:id/maes", exigirLeituraCliente("id"), async (c) => {
  const clienteId = Number(c.req.param("id"));
  return c.json(await listarMaes(c.env.DB, clienteId));
});

clientesRoutes.post("/:id/maes", exigirPapel("master"), async (c) => {
  const clienteId = Number(c.req.param("id"));
  const { nome } = await c.req.json();
  const nomeLimpo = typeof nome === "string" ? nome.trim() : "";

  if (!nomeLimpo) {
    return c.json({ erro: "Nome é obrigatório." }, 400);
  }

  const mae = await criarMae(c.env.DB, clienteId, nomeLimpo, contextoAuditoria(c));
  if (!mae) {
    return c.json({ erro: "Esse cliente já tem uma categoria-mãe com esse nome." }, 409);
  }
  return c.json(mae, 201);
});

clientesRoutes.delete("/:id/maes/:maeId", exigirPapel("master"), async (c) => {
  const clienteId = Number(c.req.param("id"));
  const maeId = Number(c.req.param("maeId"));

  const resultado = await removerMae(c.env.DB, clienteId, maeId, contextoAuditoria(c));
  if (resultado === "nao_encontrada") {
    return c.json({ erro: "Categoria-mãe não encontrada." }, 404);
  }
  if (resultado === "em_uso") {
    return c.json({ erro: "Essa mãe está em uso por algum grupo. Troque a mãe do grupo antes de apagar." }, 409);
  }
  return c.json({ ok: true });
});

// Quais mães de despesa entram na página Contas a pagar. Leitura pra equipe
// (a página filtra por elas), escrita só master (Ajustes).
clientesRoutes.get("/:id/contas-pagar-maes", exigirLeituraCliente("id"), async (c) => {
  const clienteId = Number(c.req.param("id"));
  return c.json(await listarMaesContasPagar(c.env.DB, clienteId));
});

clientesRoutes.put("/:id/contas-pagar-maes", exigirPapel("master"), async (c) => {
  const clienteId = Number(c.req.param("id"));
  const { mae_ids } = await c.req.json();

  if (!Array.isArray(mae_ids)) {
    return c.json({ erro: "Campo 'mae_ids' precisa ser uma lista." }, 400);
  }
  const maesDoCliente = new Set((await listarMaes(c.env.DB, clienteId)).map((mae) => mae.id));
  const ids = [...new Set(mae_ids.map(Number))];
  if (ids.some((id) => !maesDoCliente.has(id))) {
    return c.json({ erro: "mae_id não pertence a esse cliente." }, 400);
  }

  await salvarMaesContasPagar(c.env.DB, clienteId, ids, contextoAuditoria(c));
  return c.json({ ok: true });
});

// Mães das receitas — mesma coisa que /maes, lista própria.
clientesRoutes.get("/:id/maes-receita", exigirPapel("master", "analista"), async (c) => {
  const clienteId = Number(c.req.param("id"));
  return c.json(await listarMaesReceita(c.env.DB, clienteId));
});

clientesRoutes.post("/:id/maes-receita", exigirPapel("master"), async (c) => {
  const clienteId = Number(c.req.param("id"));
  const { nome } = await c.req.json();
  const nomeLimpo = typeof nome === "string" ? nome.trim() : "";

  if (!nomeLimpo) {
    return c.json({ erro: "Nome é obrigatório." }, 400);
  }

  const mae = await criarMaeReceita(c.env.DB, clienteId, nomeLimpo, contextoAuditoria(c));
  if (!mae) {
    return c.json({ erro: "Esse cliente já tem uma categoria-mãe de receita com esse nome." }, 409);
  }
  return c.json(mae, 201);
});

clientesRoutes.delete("/:id/maes-receita/:maeId", exigirPapel("master"), async (c) => {
  const clienteId = Number(c.req.param("id"));
  const maeId = Number(c.req.param("maeId"));

  const resultado = await removerMaeReceita(c.env.DB, clienteId, maeId, contextoAuditoria(c));
  if (resultado === "nao_encontrada") {
    return c.json({ erro: "Categoria-mãe não encontrada." }, 404);
  }
  if (resultado === "em_uso") {
    return c.json({ erro: "Essa mãe ainda tem receitas. Tire as receitas dela antes de apagar." }, 409);
  }
  return c.json({ ok: true });
});

// Convites de acesso pendentes desse cliente — a pessoa aceita entrando com
// Google (ver server/src/routes/authGoogle.js), sem precisar de senha.
// Quem já tem conta de acesso (papel "cliente") nessa empresa. Só master —
// mesma regra dos convites e do cadastro de login.
clientesRoutes.get("/:id/usuarios", exigirPapel("master"), async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ erro: "Cliente inválido." }, 400);
  return c.json(await listarUsuariosDoCliente(c.env.DB, id));
});

clientesRoutes.get("/:id/convites", exigirPapel("master", "analista"), async (c) => {
  const clienteId = Number(c.req.param("id"));
  return c.json(await listarConvites(c.env.DB, clienteId));
});

clientesRoutes.post("/:id/convites", exigirPapel("master"), async (c) => {
  const clienteId = Number(c.req.param("id"));
  const { email } = await c.req.json();
  const emailLimpo = typeof email === "string" ? email.trim().toLowerCase() : "";

  if (!emailLimpo) {
    return c.json({ erro: "E-mail é obrigatório." }, 400);
  }

  const convite = await criarConvite(c.env.DB, clienteId, emailLimpo);
  if (!convite) {
    return c.json({ erro: "Esse e-mail já está convidado ou já tem uma conta." }, 409);
  }
  return c.json(convite, 201);
});

clientesRoutes.delete("/:id/convites/:conviteId", exigirPapel("master"), async (c) => {
  const clienteId = Number(c.req.param("id"));
  const conviteId = Number(c.req.param("conviteId"));

  const resultado = await removerConvite(c.env.DB, clienteId, conviteId);
  if (resultado === "nao_encontrado") {
    return c.json({ erro: "Convite não encontrado." }, 404);
  }
  return c.json({ ok: true });
});

// Relatórios PDF: equipe gerencia; cliente lê e baixa somente os da própria empresa. Metadados no D1, arquivo no Workers
// KV (ver db/relatorios.js e o binding RELATORIOS_KV no wrangler.toml —
// KV em vez de R2 de propósito, pra não precisar ativar uma assinatura com
// cartão cadastrado só pra isso; o nível gratuito do KV já basta).
clientesRoutes.get("/:id/relatorios", exigirLeituraCliente("id"), async (c) => {
  const clienteId = Number(c.req.param("id"));
  const relatorios = await listarRelatorios(c.env.DB, clienteId);
  c.header("Cache-Control", "private, no-store");
  return c.json(c.get("usuario").papel === "cliente"
    ? relatorios.map(({ enviado_por_email: _enviadoPorEmail, ...relatorio }) => relatorio)
    : relatorios);
});

// Upload — multipart/form-data com os campos referencia (texto) e arquivo
// (o PDF). Master ou analista.
clientesRoutes.post("/:id/relatorios", exigirPapel("master", "analista"), async (c) => {
  const clienteId = Number(c.req.param("id"));
  const usuario = c.get("usuario");

  const cliente = await buscarClientePorId(c.env.DB, clienteId);
  if (!cliente) {
    return c.json({ erro: "Cliente não encontrado." }, 404);
  }

  const body = await c.req.parseBody();
  const arquivo = body.arquivo;
  const referencia = typeof body.referencia === "string" ? body.referencia.trim() : "";

  if (!referencia) {
    return c.json({ erro: "Referência é obrigatória." }, 400);
  }
  if (!(arquivo instanceof File)) {
    return c.json({ erro: "Arquivo é obrigatório." }, 400);
  }
  if (arquivo.size > RELATORIO_TAMANHO_MAXIMO_BYTES) {
    return c.json({ erro: "Arquivo maior que o limite de 20 MB." }, 400);
  }

  const bytes = new Uint8Array(await arquivo.arrayBuffer());
  if (!ehPdf(bytes)) {
    return c.json({ erro: "Só são aceitos arquivos PDF." }, 400);
  }

  const chaveKv = `relatorio:${clienteId}:${crypto.randomUUID()}`;
  await c.env.RELATORIOS_KV.put(chaveKv, bytes);

  const relatorio = await criarRelatorio(c.env.DB, clienteId, {
    referencia,
    chaveKv,
    nomeArquivo: arquivo.name,
    tamanhoBytes: arquivo.size,
    enviadoPor: usuario.sub,
  });

  return c.json(relatorio, 201);
});

// Baixa/abre o PDF em si (o resto dos campos já veio em GET /relatorios).
clientesRoutes.get("/:id/relatorios/:relatorioId/arquivo", exigirLeituraCliente("id"), async (c) => {
  const clienteId = Number(c.req.param("id"));
  const relatorioId = Number(c.req.param("relatorioId"));

  if (!Number.isSafeInteger(relatorioId) || relatorioId <= 0) return c.json({ erro: "Relatório inválido." }, 400);
  const relatorio = await buscarRelatorio(c.env.DB, clienteId, relatorioId);
  if (!relatorio) {
    return c.json({ erro: "Relatório não encontrado." }, 404);
  }

  const arquivo = await c.env.RELATORIOS_KV.get(relatorio.chave_kv, { type: "arrayBuffer" });
  if (!arquivo) {
    return c.json({ erro: "Arquivo não encontrado no armazenamento." }, 404);
  }

  return c.body(arquivo, 200, {
    "Content-Type": "application/pdf",
    "Content-Disposition": pdfDisposition(relatorio.nome_arquivo, c.req.query("download") === "1"),
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });
});

// Master ou analista.
clientesRoutes.delete("/:id/relatorios/:relatorioId", exigirPapel("master", "analista"), async (c) => {
  const clienteId = Number(c.req.param("id"));
  const relatorioId = Number(c.req.param("relatorioId"));

  const apagado = await apagarRelatorio(c.env.DB, clienteId, relatorioId);
  if (!apagado) {
    return c.json({ erro: "Relatório não encontrado." }, 404);
  }

  await c.env.RELATORIOS_KV.delete(apagado.chave_kv);
  return c.json({ ok: true });
});
