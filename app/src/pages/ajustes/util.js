import { formatBusinessTimestamp } from '../../data/period';
// Texto do botão salvar com estado (Salvar → Salvando... → Salvo!).
export const rotuloSalvar = (salvando, salvo, padrao = "Salvar alterações") => (salvando ? "Salvando..." : salvo ? "Salvo!" : padrao);

/** Timestamp SQLite UTC ou ISO com offset, exibido em São Paulo. */
export const fmtData = (iso) => formatBusinessTimestamp(iso);
