import { afterAll, beforeAll, describe, expect, it } from "vitest";

// v1.28.0: os cartões do topo contam e filtram por desfecho

const { novaOcorrencia, subir } = await import("./ajuda.js");
type Servidor = Awaited<ReturnType<typeof subir>>;

let s: Servidor;
beforeAll(async () => { s = await subir(); });
afterAll(async () => { await s.fechar(); });

const lista = async (q = "") => (await (await s.painel("GET", `/ocorrencias?vista=tratar${q}`)).json());

describe("cartões por desfecho", () => {
  it("conta por desfecho e filtra ao clicar, incluindo Sem desfecho", async () => {
    const a = await novaOcorrencia(s.url);
    const b = await novaOcorrencia(s.url);
    const antes = await lista();
    expect((await s.painel("PATCH", `/ocorrencias/${a}/desfecho`, { desfecho: "chat_ml" })).status).toBe(200);
    const d = await lista();
    expect(d.porDesfecho.chat_ml).toBe((antes.porDesfecho.chat_ml ?? 0) + 1);
    expect(d.porDesfecho.nenhum).toBe(antes.porDesfecho.nenhum - 1);
    expect(d.desfechos.chat_ml).toBe("Abrir chat com o Mercado Livre");
    const chat = (await lista("&desfecho=chat_ml")).itens.map((i: any) => i.protocolo);
    expect(chat).toContain(a);
    expect(chat).not.toContain(b);
    const sem = (await lista("&desfecho=nenhum")).itens.map((i: any) => i.protocolo);
    expect(sem).toContain(b);
    expect(sem).not.toContain(a);
    // valor desconhecido não filtra
    expect((await lista("&desfecho=toString")).total).toBe(d.total);
  });
});

describe("cartões da aba Devoluções por desfecho", () => {
  it("conta as devoluções por desfecho do caso e filtra", async () => {
    const { db } = await import("../src/db.js");
    const novo = (n: string, desfecho: string | null) => {
      const id = Number(db.prepare(
        `INSERT INTO ocorrencias (protocolo, canal, pedido, tipo, descricao, nome, email, origem, ml_claim_id, tratar, desfecho)
         VALUES (?, 'mercado_livre', ?, 'defeito', 'x', 'Comprador', '', 'ml', ?, 1, ?)`,
      ).run(`MCS-KPI-${n}`, `2000777${n}`, `KPI${n}`, desfecho).lastInsertRowid);
      db.prepare("INSERT INTO devolucoes (ocorrencia_id, status) VALUES (?, 'em_transito')").run(id);
      return `MCS-KPI-${n}`;
    };
    const dev = async (q = "") => (await (await s.painel("GET", `/devolucoes?vista=tratar${q}`)).json());
    const antes = await dev();
    const a = novo("1", "chat_ml");
    const b = novo("2", null);
    const d = await dev();
    expect(d.porDesfecho.chat_ml).toBe((antes.porDesfecho.chat_ml ?? 0) + 1);
    expect(d.porDesfecho.nenhum).toBe((antes.porDesfecho.nenhum ?? 0) + 1);
    expect(d.desfechos.chat_ml).toBe("Abrir chat com o Mercado Livre");
    const chat = (await dev("&desfecho=chat_ml")).itens.map((i: any) => i.protocolo);
    expect(chat).toContain(a);
    expect(chat).not.toContain(b);
    const sem = (await dev("&desfecho=nenhum")).itens.map((i: any) => i.protocolo);
    expect(sem).toContain(b);
    expect(sem).not.toContain(a);
  });
});
