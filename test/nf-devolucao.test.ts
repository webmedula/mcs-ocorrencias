import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// v1.30.0: nota fiscal de entrada da devolução criada no Tiny (sem emitir)
process.env.TINY_TOKEN = "token-de-teste";
const fetchReal = globalThis.fetch;
const json = (retorno: unknown) => new Response(JSON.stringify({ retorno }), { headers: { "content-type": "application/json" } });
const CHAVE = "35261239501387000103550010003452221000345222";
const notas: any[] = [];
vi.stubGlobal("fetch", async (entrada: any, init?: any) => {
  const url = new URL(String(entrada instanceof URL ? entrada.href : entrada?.url ?? entrada));
  if (url.hostname === "api.tiny.com.br") {
    const ep = url.pathname.split("/").pop()!;
    const id = url.searchParams.get("id") ?? "";
    if (ep === "pedido.obter.php" && id === "9001") return json({ status: "OK", pedido: { id: "9001", id_nota_fiscal: "5001", itens: [] } });
    if (ep === "pedido.obter.php" && id === "9002") return json({ status: "OK", pedido: { id: "9002", id_nota_fiscal: "0", itens: [] } });
    if (ep === "nota.fiscal.obter.php" && id === "5001") return json({ status: "OK", nota_fiscal: {
      id: "5001", numero: "345222", chave_acesso: CHAVE,
      cliente: { nome: "Willian Pereira Correa", tipo_pessoa: "F", cpf_cnpj: "123.456.789-00", endereco: "Rua A", numero: "10", bairro: "Centro", cep: "01000-000", cidade: "São Paulo", uf: "SP" },
      itens: [{ item: { id_produto: "77", codigo: "13598773-S", descricao: "Sensor TPMS GM 1359", unidade: "UN", quantidade: "3", valor_unitario: "25.19", ncm: "90262090" } }],
    } });
    if (ep === "nota.fiscal.incluir.php") {
      expect(init?.method).toBe("POST");
      notas.push(JSON.parse(new URLSearchParams(String(init.body)).get("nota")!));
      return json({ status: "OK", registros: [{ registro: { sequencia: "1", status: "OK", id: "6001", serie: "1", numero: "000123" } }] });
    }
    return json({ status: "Erro", erros: [{ erro: "A consulta não retornou registros" }] });
  }
  if (url.hostname !== "127.0.0.1") throw new Error("fetch inesperado: " + url.href);
  return fetchReal(entrada, init);
});

const { db } = await import("../src/db.js");
const { atualizarDevolucao, devolucaoDa } = await import("../src/devolucoes.js");
const { subir } = await import("./ajuda.js");
type Servidor = Awaited<ReturnType<typeof subir>>;

let s: Servidor;
beforeAll(async () => { s = await subir(); });
afterAll(async () => { await s.fechar(); vi.unstubAllGlobals(); });

let n = 0;
function caso(idTiny: string, itens: any[]) {
  const p = `MCS-NFE-${++n}`;
  const id = Number(db.prepare(
    `INSERT INTO ocorrencias (protocolo, canal, pedido, tipo, descricao, nome, email, origem, ml_claim_id, tiny_status, tiny_json)
     VALUES (?, 'mercado_livre', ?, 'defeito', 'x', 'Comprador', '', 'ml', ?, 'encontrado', ?)`,
  ).run(p, `2000999${n}`, `NF${n}`, JSON.stringify({ id: idTiny })).lastInsertRowid);
  db.prepare("INSERT INTO conta_venda (ocorrencia_id, preco_centavos, custo_tiny_json) VALUES (?, 10797, ?)").run(id, JSON.stringify(itens));
  db.prepare("INSERT INTO devolucoes (ocorrencia_id, status, ml_subtype, qtd_ml, qtd_ml_total) VALUES (?, 'recebida', 'return_partial', 2, 3)").run(id);
  return { id, protocolo: p };
}
const SENSOR = [{ sku: "13598773-S", titulo: "Sensor TPMS GM 1359", qtd: 3, unitario: 12.18, total: 36.54, id: "77" }];

describe("nota fiscal de entrada da devolução", () => {
  it("cria a nota de entrada só com as unidades que voltaram (inclusive com defeito), referenciando a nota de venda", async () => {
    const o = caso("9001", SENSOR);
    devolucaoDa(o.id);
    atualizarDevolucao(o.id, { unidades: { "13598773-S#1": "ok", "13598773-S#2": "defeito", "13598773-S#3": "nao_devolvida" } }, "Ana");
    notas.length = 0;
    const r = await s.painel("POST", `/ocorrencias/${o.protocolo}/devolucao/nota-entrada`);
    expect(r.status).toBe(200);
    const nf = notas[0].nota_fiscal;
    expect(nf).toMatchObject({ tipo: "E", natureza_operacao: "Devolução de venda", finalidade: "4", refNFe: CHAVE, frete_por_conta: "R" });
    expect(nf.cliente).toMatchObject({ nome: "Willian Pereira Correa", cpf_cnpj: "123.456.789-00", uf: "SP", atualizar_cliente: "N" });
    expect(nf.itens).toEqual([{ item: expect.objectContaining({ id_produto: "77", codigo: "13598773-S", quantidade: "2", valor_unitario: "25.19", tipo: "P", ncm: "90262090" }) }]);
    expect(devolucaoDa(o.id).notaEntrada).toMatchObject({ numero: "000123", qtd: 2, por: expect.any(String) });
    // uma só por devolução
    const de_novo = await s.painel("POST", `/ocorrencias/${o.protocolo}/devolucao/nota-entrada`);
    expect(de_novo.status).toBe(409);
    expect(notas).toHaveLength(1);
  });

  it("explica quando não dá: pedido sem nota de venda, ou item que não está na nota (kit)", async () => {
    const semNota = caso("9002", SENSOR);
    devolucaoDa(semNota.id);
    let r = await s.painel("POST", `/ocorrencias/${semNota.protocolo}/devolucao/nota-entrada`);
    expect(r.status).toBe(409);
    expect((await r.json()).erro).toMatch(/ainda não tem nota fiscal de venda/);
    const kit = caso("9001", [{ sku: "KIT", titulo: "Kit", qtd: 1, unitario: null, total: null, componentes: [{ sku: "LE", titulo: "Lado E", qtd: 1, unitario: 5 }, { sku: "LD", titulo: "Lado D", qtd: 1, unitario: 5 }] }]);
    r = await s.painel("POST", `/ocorrencias/${kit.protocolo}/devolucao/nota-entrada`);
    expect(r.status).toBe(409);
    expect((await r.json()).erro).toMatch(/Faça esta nota direto no Tiny/);
  });
});
