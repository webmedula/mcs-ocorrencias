import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { subir, type Servidor } from "./ajuda.js";

// v1.32.0: o chat "Perguntar à IA" dos painéis entra com o login da Central; o Gerente confere aqui com a chave dele.
let s: Servidor;
let chave = "";
beforeAll(async () => {
  s = await subir();
  chave = (await (await s.painel("POST", "/chaves", { nome: "Gerente IA chat" })).json()).token;
});
afterAll(async () => { await s.fechar(); });

const conferir = (corpo: unknown, auth?: string) =>
  fetch(s.url + "/api/admin/ia/conferir-login", {
    method: "POST",
    headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) },
    body: JSON.stringify(corpo),
  });

describe("login do chat do Gerente IA", () => {
  it("confere e-mail e senha e devolve o perfil, sem criar sessão", async () => {
    const r = await conferir({ email: process.env.ADMIN_EMAIL, senha: process.env.ADMIN_PASSWORD, ip: "200.1.2.3" }, "Bearer " + chave);
    expect(r.status).toBe(200);
    expect(r.headers.get("set-cookie")).toBeNull();
    expect(await r.json()).toMatchObject({ email: process.env.ADMIN_EMAIL, papel: "gerente" });
    const reg = await (await s.painel("GET", "/registro?so=acessos")).json();
    expect(reg.some((l: any) => l.tipo === "login_ok" && /chat do Gerente IA \(IP 200\.1\.2\.3\)/.test(l.detalhe ?? ""))).toBe(true);
  });

  it("senha errada = 401", async () => {
    const r = await conferir({ email: process.env.ADMIN_EMAIL, senha: "errada-errada" }, "Bearer " + chave);
    expect(r.status).toBe(401);
  });

  it("só a chave do Gerente IA pode usar (pessoa logada ou sem chave = 403)", async () => {
    expect((await conferir({ email: "a@b", senha: "x" })).status).toBe(403);
    expect((await s.painel("POST", "/ia/conferir-login", { email: "a@b", senha: "x" })).status).toBe(403);
  });

  it("o painel libera o chat do Gerente na CSP (frame-src)", async () => {
    const r = await fetch(s.url + "/painel");
    expect(r.headers.get("content-security-policy")).toContain("frame-src 'self' https://gerente.mcs.ind.br");
  });
});
