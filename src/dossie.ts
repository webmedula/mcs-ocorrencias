import zlib from "node:zlib";
import fs from "node:fs";
import path from "node:path";
import { CANAIS, CONFERENCIAS, DESFECHOS, STATUS, STATUS_DEVOLUCAO, TIPOS, config, type Conferencia } from "./config.js";
import { db } from "./db.js";
import { anexosQualidade, historicoQualidade, qualidadeDe } from "./devolucoes.js";
import { RISCOS_SEGURANCA, SOLUCOES_CONSUMIDOR, TRATATIVAS_FABRICANTE } from "./config.js";

// v1.35.0: dossiê do produto — todas as reclamações e devoluções de um item, com análise, fotos e arquivos.
// Sem dado pessoal do cliente (nome, e-mail, telefone): serve para o Inmetro e o fabricante.

const uploadsDir = path.join(config.dataDir, "uploads");

interface ItemProduto { titulo?: string | null; sku?: string | null; foto?: string | null }

function itensDe(json: string | null): ItemProduto[] {
  try { const j = json ? JSON.parse(json) : []; return Array.isArray(j) ? j : []; } catch { return []; }
}

/** Chave do produto: o SKU (sem diferença de maiúsculas) ou, sem SKU, o título. */
export function chaveProduto(p: ItemProduto): string | null {
  const sku = (p.sku ?? "").trim();
  if (sku) return "sku:" + sku.toUpperCase();
  const t = (p.titulo ?? "").trim().replace(/\s+/g, " ");
  return t ? "titulo:" + t.toLowerCase() : null;
}

interface Resumo { chave: string; sku: string | null; titulo: string | null; foto: string | null; casos: number; ultimo: string }

/** Produtos com casos, filtrados por nome ou SKU; os com mais casos primeiro. */
export function buscarProdutos(q: string, limite = 40): Resumo[] {
  const termo = q.trim().toLowerCase();
  const mapa = new Map<string, Resumo & { protocolos: Set<string> }>();
  const linhas = db.prepare("SELECT protocolo, criado_em, produto_json FROM ocorrencias WHERE produto_json IS NOT NULL").all() as { protocolo: string; criado_em: string; produto_json: string }[];
  for (const l of linhas) {
    for (const p of itensDe(l.produto_json)) {
      const chave = chaveProduto(p);
      if (!chave) continue;
      if (termo && !`${p.titulo ?? ""} ${p.sku ?? ""}`.toLowerCase().includes(termo)) continue;
      const r = mapa.get(chave) ?? { chave, sku: p.sku?.trim() || null, titulo: p.titulo ?? null, foto: p.foto ?? null, casos: 0, ultimo: l.criado_em, protocolos: new Set<string>() };
      if (!r.protocolos.has(l.protocolo)) { r.protocolos.add(l.protocolo); r.casos++; }
      if (l.criado_em > r.ultimo) { r.ultimo = l.criado_em; if (p.titulo) r.titulo = p.titulo; }
      if (!r.foto && p.foto) r.foto = p.foto;
      mapa.set(chave, r);
    }
  }
  return [...mapa.values()].map(({ protocolos: _p, ...r }) => r)
    .sort((a, b) => b.casos - a.casos || b.ultimo.localeCompare(a.ultimo)).slice(0, limite);
}

/** Todos os casos do produto, do mais novo ao mais velho. */
export function montarDossie(chave: string) {
  const linhas = db.prepare(
    `SELECT o.id, o.protocolo, o.pedido, o.criado_em, o.origem, o.canal, o.tipo, o.status, o.desfecho, o.descricao, o.anonimizada, o.produto_json,
            d.status AS dev_status, d.conferencia, d.conferida_por, d.conferida_em, d.motivo_real, d.conferencia_obs, d.recebida_em, d.qualidade_json
     FROM ocorrencias o LEFT JOIN devolucoes d ON d.ocorrencia_id = o.id
     WHERE o.produto_json IS NOT NULL ORDER BY o.criado_em DESC, o.id DESC`,
  ).all() as any[];
  let produto: { sku: string | null; titulo: string | null; foto: string | null } | null = null;
  const casos: any[] = [];
  for (const l of linhas) {
    const item = itensDe(l.produto_json).find((p) => chaveProduto(p) === chave);
    if (!item) continue;
    if (!produto) produto = { sku: item.sku?.trim() || null, titulo: item.titulo ?? null, foto: item.foto ?? null };
    else if (!produto.foto && item.foto) produto.foto = item.foto;
    const q = qualidadeDe(l.qualidade_json);
    casos.push({
      protocolo: l.protocolo, pedido: l.pedido, abertaEm: l.criado_em,
      origem: l.origem === "ml" ? "Mercado Livre (reclamação)" : "Formulário do site",
      canal: CANAIS[l.canal as keyof typeof CANAIS] ?? l.canal, assunto: TIPOS[l.tipo as keyof typeof TIPOS] ?? l.tipo,
      status: STATUS[l.status as keyof typeof STATUS] ?? l.status,
      desfecho: l.desfecho ? DESFECHOS[l.desfecho as keyof typeof DESFECHOS] ?? l.desfecho : null,
      relato: l.anonimizada ? null : l.descricao,
      devolucao: l.dev_status ? {
        status: STATUS_DEVOLUCAO[l.dev_status as keyof typeof STATUS_DEVOLUCAO] ?? l.dev_status,
        recebidaEm: l.recebida_em,
        comoVoltou: l.conferencia ? CONFERENCIAS[l.conferencia as Conferencia] ?? l.conferencia : null,
        defeitoFuncionamento: l.conferencia === "defeito_funcionamento",
        conferidaPor: l.conferida_por, conferidaEm: l.conferida_em, motivoReal: l.motivo_real, observacoes: l.conferencia_obs,
      } : null,
      qualidade: q ? {
        lote: q.lote ?? null, risco: q.risco ? RISCOS_SEGURANCA[q.risco] : null,
        solucao: q.solucao ? SOLUCOES_CONSUMIDOR[q.solucao] : null, analise: q.analise ?? null,
        fabricante: q.fabricante ? TRATATIVAS_FABRICANTE[q.fabricante] : null, acaoCorretiva: q.acaoCorretiva ?? null,
      } : null,
      historico: historicoQualidade(l.id),
      fotos: db.prepare("SELECT id, original, mime FROM anexos WHERE ocorrencia_id = ? ORDER BY id").all(l.id) as { id: number; original: string; mime: string }[],
      arquivos: anexosQualidade(l.id),
    });
  }
  if (!produto) return null;
  const contar = (f: (c: any) => string | null | undefined) => {
    const m: Record<string, number> = {};
    for (const c of casos) { const k = f(c); if (k) m[k] = (m[k] ?? 0) + 1; }
    return m;
  };
  return {
    chave, produto, total: casos.length,
    porAssunto: contar((c) => c.assunto), porComoVoltou: contar((c) => c.devolucao?.comoVoltou),
    defeitosFuncionamento: casos.filter((c: any) => c.devolucao?.defeitoFuncionamento).length,
    casos,
  };
}

// ---------- ZIP (sem compressão, com CRC do zlib do Node) ----------
export interface ArquivoZip { nome: string; dados: Buffer }

export function gerarZip(arquivos: ArquivoZip[]): Buffer {
  const partes: Buffer[] = [];
  const central: Buffer[] = [];
  let pos = 0;
  const agora = new Date();
  const hora = (agora.getHours() << 11) | (agora.getMinutes() << 5) | Math.floor(agora.getSeconds() / 2);
  const data = ((agora.getFullYear() - 1980) << 9) | ((agora.getMonth() + 1) << 5) | agora.getDate();
  for (const a of arquivos) {
    const nome = Buffer.from(a.nome, "utf8");
    const crc = zlib.crc32(a.dados);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(0, 8);
    local.writeUInt16LE(hora, 10); local.writeUInt16LE(data, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(a.dados.length, 18); local.writeUInt32LE(a.dados.length, 22); local.writeUInt16LE(nome.length, 26); local.writeUInt16LE(0, 28);
    partes.push(local, nome, a.dados);
    const cab = Buffer.alloc(46);
    cab.writeUInt32LE(0x02014b50, 0); cab.writeUInt16LE(20, 4); cab.writeUInt16LE(20, 6); cab.writeUInt16LE(0x0800, 8); cab.writeUInt16LE(0, 10);
    cab.writeUInt16LE(hora, 12); cab.writeUInt16LE(data, 14); cab.writeUInt32LE(crc, 16);
    cab.writeUInt32LE(a.dados.length, 20); cab.writeUInt32LE(a.dados.length, 24); cab.writeUInt16LE(nome.length, 28);
    cab.writeUInt32LE(pos, 42);
    central.push(cab, nome);
    pos += 30 + nome.length + a.dados.length;
  }
  const tamCentral = central.reduce((s, b) => s + b.length, 0);
  const fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(arquivos.length, 8); fim.writeUInt16LE(arquivos.length, 10);
  fim.writeUInt32LE(tamCentral, 12); fim.writeUInt32LE(pos, 16);
  return Buffer.concat([...partes, ...central, fim]);
}

const seguro = (s: string) => s.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").slice(0, 120);

/** Arquivos do zip do dossiê: resumo em CSV (feito por quem chama) e, por caso, as fotos e os arquivos da tratativa. */
export function arquivosDoDossie(d: NonNullable<ReturnType<typeof montarDossie>>): ArquivoZip[] {
  const saida: ArquivoZip[] = [];
  const ler = (arquivo: string) => { try { return fs.readFileSync(path.join(uploadsDir, path.basename(arquivo))); } catch { return null; } };
  for (const c of d.casos) {
    for (const f of c.fotos) {
      const r = db.prepare("SELECT arquivo FROM anexos WHERE id = ?").get(f.id) as { arquivo: string } | undefined;
      const dados = r && ler(r.arquivo);
      if (dados) saida.push({ nome: `${c.protocolo}/fotos-do-cliente/${f.id}-${seguro(f.original)}`, dados });
    }
    for (const a of c.arquivos) {
      const r = db.prepare("SELECT arquivo FROM qualidade_anexos WHERE id = ?").get(a.id) as { arquivo: string } | undefined;
      const dados = r && ler(r.arquivo);
      if (dados) saida.push({ nome: `${c.protocolo}/tratativa-fornecedor/${a.id}-${seguro(a.original)}`, dados });
    }
  }
  return saida;
}
