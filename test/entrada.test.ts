import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { subir, type Servidor } from "./ajuda.js";

let s: Servidor;
beforeAll(async () => { s = await subir(); });
afterAll(async () => { await s.fechar(); });

describe("porta de entrada app.mcs.ind.br", () => {
  it("abre a lista dos sistemas na raiz do app.mcs.ind.br", async () => {
    const r = await fetch(s.url + "/", { headers: { "x-forwarded-host": "app.mcs.ind.br" } });
    const html = await r.text();
    expect(r.status).toBe(200);
    expect(html).toContain("Sistemas internos");
    expect(html).toContain("https://analytics.mcs.ind.br/");
  });
  it("no endereço da Central a raiz continua sendo o formulário", async () => {
    const html = await (await fetch(s.url + "/", { headers: { "x-forwarded-host": "atendimento.mcs.ind.br" } })).text();
    expect(html).not.toContain("Sistemas internos");
  });
});
