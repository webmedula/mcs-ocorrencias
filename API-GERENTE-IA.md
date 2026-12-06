# API do Gerente IA — Central de Ocorrências v1.32.1

Documento para configurar o serviço **mcs-gerente** (ou qualquer automação) para consultar a Central.

## Acesso

1. Entre no painel como **gerente** → aba **Equipe** → **Chaves do Gerente IA** → *Gerar chave*.
2. Copie a chave (`mcsia_…`). Ela aparece **uma única vez**. Guarde como variável de ambiente do serviço que vai usá-la, por exemplo `OCORRENCIAS_API_KEY`.
3. Toda chamada leva o cabeçalho `Authorization: Bearer <chave>`.
4. Para cortar o acesso, use **Revogar** na mesma tela: vale na hora.

Base: `https://atendimento.mcs.ind.br/api/admin`

## O que a chave permite

| Ação | Rota | Chave IA |
|---|---|---|
| Listar / buscar ocorrências | `GET /ocorrencias?q=&canal=&status=&origem=&responsavel=&pagina=` (`origem=ml` ou `formulario`; `responsavel=nenhum` ou o id da pessoa) | sim |
| Definir o responsável (v1.7.0) | `PATCH /ocorrencias/{protocolo}/responsavel` `{"usuarioId":3}` (`null` tira; ids das pessoas em `equipe` da lista) | sim |
| Ler uma ocorrência (relato, dados do Tiny, histórico) | `GET /ocorrencias/{protocolo}` | sim |
| Mudar status | `PATCH /ocorrencias/{protocolo}/status` `{"status":"em_analise"}` | sim |
| Registrar desfecho e custo (v1.6.0) | `PATCH /ocorrencias/{protocolo}/desfecho` `{"desfecho":"reenvio","custo":49.9}` (`custo` em reais, opcional; `desfecho: null` apaga) | sim |
| Anotar (nota interna, o cliente não vê) | `POST /ocorrencias/{protocolo}/notas` `{"texto":"…"}` | sim |
| **Responder o comprador no Mercado Livre** | `POST /ocorrencias/{protocolo}/ml/mensagem` `{"texto":"…"}` (até 2000 caracteres; 20 por hora) | sim |
| Listar devoluções do ML (v1.8.0) | `GET /devolucoes?status=&q=&pagina=` (status: `aguardando_liberacao`, `liberada`, `em_transito`, `nao_entregue`, `recebida`, `conferida`, `em_contestacao`, `encerrada`, `cancelada`) | sim |
| Ler a devolução de uma ocorrência | `GET /ocorrencias/{protocolo}/devolucao` (também vem no campo `devolucao` do detalhe) | sim |
| Conferir, lançar custos, atualizar, contestar | `PATCH /ocorrencias/{protocolo}/devolucao`, `POST …/devolucao/atualizar`, `POST …/devolucao/contestar` | **não** |
| Conta da venda do ML (v1.9.0) | vem no campo `conta` do detalhe: `preco`, `tarifa`, `freteIda`, `etiqueta`, `reembolso`, `creditos`, `custoProduto`, `custoOrigem` (`tiny` ou `manual`, v1.10.0), `custoTiny`, `custoTinyItens`, `cancelamentos`, `cancelProduto`, `tarifaCancelada`, `envioCancelado` (v1.10.4, como no Recebimento do ML), `custoConta` (o custo que entra no resultado, v1.10.1), `totalMl`, `resultado`, `pendencia`, `reputacaoAfetada`, `lancamentos` | sim (leitura) |
| Filtrar por pendência com o ML | `GET /ocorrencias?pendencia=aguardando\|creditou\|negou\|alguma` | sim |
| Editar a conta (custo do produto, pendência, reputação) | `PATCH /ocorrencias/{protocolo}/conta` | **não** |
| Ler modelos de resposta | `GET /modelos?protocolo={protocolo}` (traz `texto_pronto` já com nome, protocolo e pedido) | sim |
| Criar/editar modelos | `POST/PATCH/DELETE /modelos` | **não** |
| Baixar/anonimizar/excluir dados de uma ocorrência | `/ocorrencias/{protocolo}/exportar`, `/anonimizar`, `/excluir` | **não** |
| Responder o cliente (envia e-mail) | `POST /ocorrencias/{protocolo}/resposta` | **não** |
| Ver fotos | `GET /anexos/{id}` | **não** |
| Exportar a lista em CSV | `GET /ocorrencias.csv` | **não** |
| Números (contagens, tempos) | `GET /estatisticas?dias=7\|30\|90\|365` | sim |
| Conexão e faturamento do ML (v1.12.0) | `GET /ml/status`, `GET /ml/faturamento` | sim (leitura) |
| Lançamentos brutos do ML de uma ocorrência (v1.12.0) | `GET /ocorrencias/{protocolo}/ml/financeiro-bruto` | sim |
| Conectar/sincronizar/desconectar o ML | `POST /ml/conectar`, `POST /ml/sincronizar`, `POST /ml/faturamento/sincronizar`, `DELETE /ml` | **não** |
| Lista de backups (v1.12.0) | `GET /backups` (só nomes, tamanho e data) | sim |
| Criar ou baixar backup | `POST /backups`, `GET /backups/{nome}`, `GET /backups/fotos.tar.gz` | **não** |
| Registro de atividades (v1.12.0) | `GET /registro` (`?so=acessos` só logins e alertas; últimas 100 linhas) | sim |
| Saúde do produto (v1.14.1) | `GET /saude-produtos?desde=AAAA-MM-DD&ate=AAAA-MM-DD` (uma linha por reclamação do período: produto, tipo, motivo do ML, conferência da devolução, custo; sem nome, e-mail, telefone ou pedido) | sim |
| Equipe (v1.12.0) | `GET /usuarios` (nome, e-mail, papel, ativo, último login) | sim |
| Criar/editar pessoas, chaves | `POST/PATCH /usuarios`, `/chaves` | **não** |

Tudo que a chave faz fica no histórico com o autor **Gerente IA**.

### Reclamações do Mercado Livre

O detalhe traz também `produtos` (reclamações do Mercado Livre e, desde a v1.7.0, ocorrências do formulário com pedido encontrado no Tiny; nestas `permalink` é nulo): lista com `titulo`, `sku`, `variacao`, `qtd`, `preco`, `permalink` (anúncio) e `foto` (arquivo guardado na Central; para ver a imagem, `GET /produto-img/{foto}` com a mesma chave).

Ocorrências com `origem: "ml"` vêm da reclamação do Mercado Livre e têm `prazo_em` (limite para responder). O detalhe traz o objeto `ml`: `claim` (tipo, etapa, motivo, ações disponíveis), `mensagens` (quem escreveu, texto, data), `destinatario` (`complainant` = comprador, `mediator` = mediador quando em disputa) e `encerrada`. Para essas ocorrências o e-mail ao cliente não existe; a resposta é `POST …/ml/mensagem`. Reclamação encerrada devolve 409. A chave IA **não** conecta nem desconecta o Mercado Livre.

Valores de `status`: `nova`, `em_analise`, `aguardando_cliente`, `resolvida`.
Valores de `desfecho`: `reembolso_total`, `reembolso_parcial`, `reenvio`, `troca`, `devolucao`, `cupom`, `orientacao`, `sem_acao`.
Valores de `canal`: `mercado_livre`, `shopee`, `tiktok_shop`, `loja_propria`.

A mudança de status aparece para o cliente na consulta ("Status atualizado: …"). Notas internas nunca aparecem.

## Exemplos

```bash
# ocorrências novas
curl -s -H "Authorization: Bearer $OCORRENCIAS_API_KEY" \
  "https://atendimento.mcs.ind.br/api/admin/ocorrencias?status=nova"

# detalhe
curl -s -H "Authorization: Bearer $OCORRENCIAS_API_KEY" \
  "https://atendimento.mcs.ind.br/api/admin/ocorrencias/MCS-20261005-7VTHZU"

# colocar em análise
curl -s -X PATCH -H "Authorization: Bearer $OCORRENCIAS_API_KEY" -H "Content-Type: application/json" \
  -d '{"status":"em_analise"}' \
  "https://atendimento.mcs.ind.br/api/admin/ocorrencias/MCS-20261005-7VTHZU/status"

# anotar
curl -s -X POST -H "Authorization: Bearer $OCORRENCIAS_API_KEY" -H "Content-Type: application/json" \
  -d '{"texto":"Resumo: cliente aguarda reenvio."}' \
  "https://atendimento.mcs.ind.br/api/admin/ocorrencias/MCS-20261005-7VTHZU/notas"
```

A lista devolve `{ itens, total, pagina, porPagina, contagem }`, com 25 itens por página e `contagem` por status. O detalhe devolve os dados do cliente, `tiny` (pedido encontrado, quando houver), `anexos` (só metadados) e `eventos` (`publico` 1 = o cliente vê; `autor` = quem fez).

## Dados pessoais

As respostas trazem nome, e-mail e telefone dos clientes (LGPD). Use a chave só em serviços seus, nunca a coloque em código público e revogue se houver suspeita de vazamento.

## Login do chat dos painéis (v1.32.0)

`POST /api/admin/ia/conferir-login` com `Authorization: Bearer mcsia_...` e corpo `{ "email", "senha", "ip"? }`.
Responde `200 { id, nome, email, papel }` quando a senha confere, `401` quando não, `403` sem a chave do Gerente IA
e `429` depois de 10 tentativas em 15 minutos. Não cria sessão nem cookie; o acesso aparece no registro de atividades.
É o que o Gerente usa para o chat "Perguntar à IA" entrar com o mesmo e-mail e senha da Central.
