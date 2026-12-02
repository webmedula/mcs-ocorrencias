import { describe, expect, it, vi } from "vitest";

// v1.26.3: pedido do ML no Tiny pelo número da venda, do carrinho ou "S" + envio. Tiny respondido aqui mesmo.
process.env.TINY_TOKEN = "token-de-teste";
const pesquisas: string[] = [];
let existe = "";
const json = (retorno: unknown) => new Response(JSON.stringify({ retorno }), { headers: { "content-type": "application/json" } });
vi.stubGlobal("fetch", async (entrada: any) => {
  const url = new URL(String(entrada instanceof URL ? entrada.href : entrada?.url ?? entrada));
  if (url.hostname !== "api.tiny.com.br") throw new Error("fetch inesperado: " + url.href);
  const valor = url.searchParams.get("numeroEcommerce") ?? url.searchParams.get("numero") ?? "";
  pesquisas.push(valor);
  if (url.searchParams.get("numeroEcommerce") === existe)
    return json({ status: "OK", pedidos: [{ pedido: { id: "777", numero: "15", numero_ecommerce: existe } }] });
  return json({ status: "Erro", erros: [{ erro: "A consulta não retornou registros" }] });
});

const { buscarPedidoMl, buscarPedidoMlDetalhado } = await import("../src/tiny.js");

describe("pedido do Mercado Livre no Tiny", () => {
  it("acha pelo número da venda", async () => {
    existe = "2000019720672390";
    expect(await buscarPedidoMl("2000019720672390", "2000016208493965", "48604386730")).toMatchObject({ status: "encontrado", pedido: { id: "777" } });
  });

  it("acha pelo carrinho quando o Tiny guardou o número do carrinho", async () => {
    existe = "2000016208493965";
    expect(await buscarPedidoMl("2000019720672390", "2000016208493965", "48604386730")).toMatchObject({ status: "encontrado" });
  });

  it("acha por S + envio quando o Tiny guardou o envio", async () => {
    existe = "S48604386730";
    pesquisas.length = 0;
    expect(await buscarPedidoMl("2000019720672390", "2000016208493965", "48604386730")).toMatchObject({ status: "encontrado", pedido: { numeroEcommerce: "S48604386730" } });
    expect(pesquisas).toContain("2000016208493965");
  });

  it("sem nenhum dos três: não encontrado", async () => {
    existe = "outro";
    expect(await buscarPedidoMl("2000019720672390", null, "48604386730")).toEqual({ status: "nao_encontrado" });
  });

  it("diz por quais números procurou (v1.27.1)", async () => {
    existe = "outro";
    const r = await buscarPedidoMlDetalhado("2000019720672390", "2000016208493965", "48604386730");
    expect(r).toEqual({ resultado: { status: "nao_encontrado" }, tentativas: ["2000019720672390", "2000016208493965", "S48604386730"] });
  });
});
