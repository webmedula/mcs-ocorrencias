import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db.js";
import { codigosDoBipe } from "../src/admin.js";
import { novaOcorrencia, subir, type Servidor } from "./ajuda.js";

// v1.18.0: leitor de código de barras na aba Devoluções
let s: Servidor;
let caso = "";
beforeAll(async () => {
  s = await subir();
  caso = await novaOcorrencia(s.url, { pedido: "2000012345678901" });
  const id = (db.prepare("SELECT id FROM ocorrencias WHERE protocolo = ?").get(caso) as { id: number }).id;
  db.prepare("UPDATE ocorrencias SET origem = 'ml', ml_claim_id = '5311112222' WHERE id = ?").run(id);
  db.prepare("INSERT INTO devolucoes (ocorrencia_id, status, envio_id, return_id, rastreio) VALUES (?, 'em_transito', '44187654321', '22011112222', 'QR123456789BR')").run(id);
  await novaOcorrencia(s.url, { pedido: "OUTRO-1" });
});
afterAll(async () => { await s.fechar(); });

const bipar = async (codigo: string) => (await s.painel("GET", "/bipar?codigo=" + encodeURIComponent(codigo))).json();

describe("bipar pacote", () => {
  it("tira os códigos do que o leitor digitou, inclusive o JSON do QR do Mercado Livre", () => {
    expect(codigosDoBipe(" 44187654321 ")).toEqual(["44187654321"]);
    expect(codigosDoBipe('{"id":"44187654321","t":"lm"}')).toContain("44187654321");
    // teclado em outro layout troca as aspas e os dois-pontos
    expect(codigosDoBipe("{`id`Ç`44187654321`,`t`Ç`lm`}")).toContain("44187654321");
    expect(codigosDoBipe("qr123456789br")).toContain("QR123456789BR");
  });

  it("acha o caso pelo envio da devolução, QR, rastreio, devolução, reclamação, pedido e protocolo", async () => {
    for (const c of ["44187654321", '{"id":"44187654321","t":"lm"}', "qr123456789br", "22011112222", "5311112222", "2000012345678901", caso.toLowerCase()]) {
      const r = await bipar(c);
      expect(r.itens.map((i: any) => i.protocolo), c).toEqual([caso]);
    }
  });

  it("acha pelo número do carrinho que a tela do ML mostra no lugar do número da venda (v1.26.1)", async () => {
    const id = (db.prepare("SELECT id FROM ocorrencias WHERE protocolo = ?").get(caso) as { id: number }).id;
    db.prepare("INSERT INTO conta_venda (ocorrencia_id, carrinho) VALUES (?, '2000016167264129') ON CONFLICT(ocorrencia_id) DO UPDATE SET carrinho = excluded.carrinho").run(id);
    expect((await bipar("2000016167264129")).itens.map((i: any) => i.protocolo)).toEqual([caso]);
    const lista = await (await s.painel("GET", "/ocorrencias?q=2000016167264129")).json();
    expect(lista.itens.map((i: any) => i.protocolo)).toContain(caso);
    const devs = await (await s.painel("GET", "/devolucoes?q=2000016167264129")).json();
    expect(devs.itens.map((i: any) => i.protocolo)).toContain(caso);
  });

  it("não acha por trecho nem código desconhecido", async () => {
    expect((await bipar("4418765")).itens).toEqual([]);
    expect((await bipar("99999999999")).itens).toEqual([]);
    expect((await s.painel("GET", "/bipar?codigo=")).status).toBe(400);
  });

  it("etiqueta que o ML não mostra: lista as que não chegaram e liga a etiqueta ao caso escolhido (v1.24.0)", async () => {
    const prot = await novaOcorrencia(s.url, { pedido: "2000019999000001" });
    const id = (db.prepare("SELECT id FROM ocorrencias WHERE protocolo = ?").get(prot) as { id: number }).id;
    db.prepare("UPDATE ocorrencias SET origem = 'ml' WHERE id = ?").run(id);
    db.prepare("INSERT INTO devolucoes (ocorrencia_id, origem, status, ml_status, envio_id) VALUES (?, 'entrega', 'em_transito', 'entrega_a_caminho', '48449886999')").run(id);
    const r = await bipar("48605953439");
    expect(r.itens).toEqual([]);
    expect(r.candidatos[0].protocolo).toBe(prot);
    const v = await (await s.painel("POST", "/bipar/vincular", { codigo: "48605953439", protocolo: prot })).json();
    expect(v.itens[0].protocolo).toBe(prot);
    const d = db.prepare("SELECT status, ml_status, codigo_volta, recebida_em FROM devolucoes WHERE ocorrencia_id = ?").get(id) as any;
    expect(d).toMatchObject({ status: "recebida", ml_status: "entrega_nao_realizada", codigo_volta: "48605953439" });
    expect(d.recebida_em).toBeTruthy();
    // próximo bipe acha direto e ela sai da lista de candidatas
    expect((await bipar("48605953439")).itens.map((i: any) => i.protocolo)).toEqual([prot]);
    expect((await bipar("99999999998")).candidatos.map((i: any) => i.protocolo)).not.toContain(prot);
    // v1.24.3: pacote sem reclamação já recebido e sem etiqueta de volta também aparece na lista
    const p2 = await novaOcorrencia(s.url, { pedido: "2000019473474248" });
    const id2 = (db.prepare("SELECT id FROM ocorrencias WHERE protocolo = ?").get(p2) as { id: number }).id;
    db.prepare("INSERT INTO devolucoes (ocorrencia_id, origem, status, ml_status, envio_id) VALUES (?, 'entrega', 'recebida', 'entrega_nao_realizada', '48490674819')").run(id2);
    expect((await bipar("48608227567")).candidatos.map((i: any) => i.protocolo)).toContain(p2);
    const v2 = await (await s.painel("POST", "/bipar/vincular", { codigo: "48608227567", pedido: "2000019473474248" })).json();
    expect(v2.itens[0].protocolo).toBe(p2);
    expect((await bipar("48608227567")).itens.map((i: any) => i.protocolo)).toEqual([p2]);
    // v1.24.6: pelo Ref. ID da etiqueta (envio de ida)
    const p3 = await novaOcorrencia(s.url, { pedido: "2000019473470000" });
    const id3 = (db.prepare("SELECT id FROM ocorrencias WHERE protocolo = ?").get(p3) as { id: number }).id;
    db.prepare("INSERT INTO devolucoes (ocorrencia_id, origem, status, ml_status, envio_id) VALUES (?, 'entrega', 'recebida', 'entrega_nao_realizada', '48490670000')").run(id3);
    const v3 = await (await s.painel("POST", "/bipar/vincular", { codigo: "48608220000", pedido: "48490670000" })).json();
    expect(v3.itens[0].protocolo).toBe(p3);
    // pela venda também
    expect((await s.painel("POST", "/bipar/vincular", { codigo: "48605953439", pedido: "2000019999000001" })).status).toBe(200);
    expect((await s.painel("POST", "/bipar/vincular", { codigo: "48605953439" })).status).toBe(400);
  });
});
