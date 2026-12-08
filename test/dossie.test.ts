import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db.js";
import { gerarZip } from "../src/dossie.js";
import { novaOcorrencia, subir, type Servidor } from "./ajuda.js";

// v1.35.0: dossiê do produto
let s: Servidor;
let a = "", b = "", c = "";
beforeAll(async () => {
  s = await subir();
  a = await novaOcorrencia(s.url, { pedido: "DOS-1" });
  b = await novaOcorrencia(s.url, { pedido: "DOS-2" });
  c = await novaOcorrencia(s.url, { pedido: "DOS-3" });
  const lant = JSON.stringify([{ titulo: "Lanterna LED 1000", sku: "lan-1000" }]);
  const set = db.prepare("UPDATE ocorrencias SET produto_json = ? WHERE protocolo = ?");
  set.run(lant, a);
  set.run(JSON.stringify([{ titulo: "Lanterna LED 1000 (anúncio novo)", sku: "LAN-1000" }]), b);
  set.run(JSON.stringify([{ titulo: "Fita LED 5m", sku: "FITA-5" }]), c);
  const id = (db.prepare("SELECT id FROM ocorrencias WHERE protocolo = ?").get(a) as { id: number }).id;
  db.prepare("INSERT INTO devolucoes (ocorrencia_id, origem, status) VALUES (?, 'site', 'recebida')").run(id);
  await s.painel("PATCH", `/ocorrencias/${a}/devolucao`, { conferencia: "defeito_funcionamento", qualidade: { lote: "L-9", risco: "nao" } });
});
afterAll(async () => { await s.fechar(); });

describe("dossiê do produto", () => {
  it("busca junta o mesmo SKU e filtra pelo nome", async () => {
    const r = await (await s.painel("GET", "/produtos/busca?q=lanterna")).json();
    expect(r.produtos).toHaveLength(1);
    expect(r.produtos[0]).toMatchObject({ chave: "sku:LAN-1000", casos: 2 });
  });

  it("monta os casos com a análise, sem dado do cliente", async () => {
    const d = await (await s.painel("GET", "/dossie?chave=" + encodeURIComponent("sku:LAN-1000"))).json();
    expect(d.total).toBe(2);
    expect(d.defeitosFuncionamento).toBe(1);
    const ca = d.casos.find((x: any) => x.protocolo === a);
    expect(ca.qualidade.lote).toBe("L-9");
    expect(ca.devolucao.comoVoltou).toBe("Voltou com defeito de funcionamento");
    expect(JSON.stringify(d)).not.toContain("cliente@teste.local");
    expect(JSON.stringify(d)).not.toContain("Cliente Teste");
  });

  it("baixa o zip com o resumo", async () => {
    const r = await s.painel("GET", "/dossie.zip?chave=" + encodeURIComponent("sku:LAN-1000"));
    expect(r.status).toBe(200);
    const buf = Buffer.from(await r.arrayBuffer());
    expect(buf.readUInt32LE(0)).toBe(0x04034b50);
    expect(buf.includes(Buffer.from("resumo-dos-casos.csv"))).toBe(true);
    expect(buf.includes(Buffer.from(a))).toBe(true);
  });

  it("a busca das listas acha pelo SKU do produto", async () => {
    const r = await (await s.painel("GET", "/ocorrencias?q=FITA-5&vista=todas")).json();
    expect(r.itens.map((i: any) => i.protocolo)).toEqual([c]);
  });

  it("gerarZip faz um zip válido", () => {
    const z = gerarZip([{ nome: "a.txt", dados: Buffer.from("oi") }]);
    expect(z.readUInt32LE(z.length - 22)).toBe(0x06054b50);
  });
});
