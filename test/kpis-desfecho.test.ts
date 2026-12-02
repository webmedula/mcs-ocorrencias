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
