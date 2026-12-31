# Como o app executa um plugin

Contrato entre `public/plugin-runtime.js` (igual em todas as plataformas) e o hospedeiro de cada uma: `src/electron/plugins/` no desktop, `Plugins*.kt` no Android e `Plugins*.swift` no iPhone. Os três se comportam igual.

## Pacote

Um arquivo de texto `.openfy-plugin`: `{"manifest": {...}, "code": "..."}`. Até 1,5 MB. Quem lê e valida é `__openfy.check(texto)`, no contexto confiável.

## Dois contextos

- **Confiável:** só o `plugin-runtime.js`. Roda `check` e `clean`. Nunca recebe código de plugin.
- **Do plugin:** o `plugin-runtime.js` e depois o código. É criado na primeira chamada, reaproveitado, e descartado quando o plugin muda, é desligado, trava ou estoura o tempo.

Nenhum tem rede, arquivos, DOM ou ponte nativa. Todas as funções recebem e devolvem texto JSON.

## Uma chamada

`call(kind, args)`, com `kind` em `search {query}`, `suggest {query}`, `artist {id}`, `collection {id}`, `link {url}`, `audio {id, title, artist, album, duration, formats}`:

1. Sem plugin ligado, ou sem essa capacidade no manifesto: erro `NO_PLUGIN`.
2. `__openfy.start(JSON({call, kind, args, settings}))`, com `call` um inteiro novo.
3. `__openfy.take(call)` → `{requests, result}`.
   - `result` presente: vai para o passo 5.
   - há `requests`: o hospedeiro confere e faz todos em paralelo (no máximo 8 por vez), depois `__openfy.deliver(JSON({call, answers}))` e volta ao passo 3.
   - nenhum dos dois: espera 50 ms e volta ao passo 3 (outra chamada pode estar buscando algo comum).
4. Limites: 180 s e 400 pedidos por chamada. Passou: descarta o contexto do plugin, erro `INTERRUPTED` com detalhe `plugin timeout`.
5. `result.error` vira erro com o mesmo código. `result.value` passa por `__openfy.clean(JSON({kind, value, input: args}))`, no contexto confiável, e o que sai é o que o app usa.

Do JavaScript só são aceitos os códigos `OFFLINE`, `UNAVAILABLE`, `RATE_LIMITED`, `EXTRACTOR_OUTDATED`, `INTERRUPTED`, `INVALID_INPUT` e `UNSUPPORTED_FORMAT`; qualquer outro vira `EXTRACTOR_OUTDATED`. `NO_PLUGIN` é só do hospedeiro.

Cada chamada, e cada download, pertence ao plugin que estava ligado quando começou. Se ele for trocado, desligado, atualizado ou removido, a chamada termina com `NO_PLUGIN` (detalhe `plugin changed`) e o download volta para a fila, do zero e sem gastar tentativa. Uma chamada atrasada nunca recria o contexto de um plugin que já não está ligado.

`start`, `take` e `deliver` são avaliações separadas, para as promessas andarem entre uma e outra.

## Pedidos de rede

Cada pedido é `{id, url, method, headers, body}`. O hospedeiro confere no código nativo:

- `https`, porta 443, sem usuário e senha, e o servidor na lista `hosts` do manifesto. `*.exemplo.com` vale para qualquer nome abaixo de `exemplo.com`, não para ele mesmo.
- método `GET` ou `POST`; corpo até 1 MB.
- cabeçalhos: nome `[A-Za-z0-9-]{1,40}`, valor de texto sem quebra de linha. São descartados `Cookie`, `Host`, `Content-Length`, `Connection`, `Transfer-Encoding`, `Origin-Trial` e os que começam com `Proxy-` ou `Sec-`.
- redirecionamento: no máximo 5, cada destino conferido do mesmo jeito.
- resposta: texto UTF-8 até 16 MB, 30 s. Sem cookies guardados ou enviados.

Resposta entregue: `{id, response: {status, url, headers, text}}`, com nomes de cabeçalho em minúsculas e sem `set-cookie`. Falha: `{id, error: {code, detail}}`, com `OFFLINE`, `INTERRUPTED` ou `INVALID_INPUT` (servidor não permitido: detalhe `host not allowed: <servidor>`). Status HTTP de erro não é falha.

## Áudio

`clean` de `audio` devolve `{url, format, headers, size, version, duration}`. O download e a reprodução conferem o endereço, e cada redirecionamento, na mesma lista `hosts`, e enviam os `headers` recebidos pelos mesmos filtros. `version` faz o papel do antigo `itag`: um download só continua de onde parou se `format`, `version` e tamanho forem os mesmos. Uma resposta que ignora o `Range` só é aceita se couber em 16 MB ou for gravada em fluxo, sem ir inteira para a memória. Endereço recusado: pede `audio` de novo, como hoje.

## Identificadores

Música `[A-Za-z0-9_-]{1,48}`; artista e lista `[A-Za-z0-9_-]{1,80}`; arquivo `<id da música>.(m4a|mp3|webm)`. `webm` só existe por causa de downloads antigos.

## Capas

Qualquer endereço `https`, porta 443, até 2048 caracteres, com nome de servidor (não um IP, nem `localhost`, `*.local` ou `*.internal`).

## Plugins instalados

Uma pasta privada, um arquivo por plugin: `{manifest, code, settings, sha256}`; e o `id` do plugin ligado. **Só um fica ligado por vez.** Instalar liga o plugin novo; atualizar mantém ligado ou desligado e as configurações. Escrita atômica.

| Método | Resposta |
|---|---|
| `listPlugins()` | `{plugins: PluginInfo[]}` |
| `previewPlugin({data})`, `previewPlugin({url})` ou `previewPlugin({updateOf})` | `{preview: PluginPreview \| null}`; `null` se `updateOf` não tem versão maior |
| `installPlugin({token})` | `{plugins}`; só instala o que foi mostrado na última prévia |
| `setPluginEnabled({id, enabled})` | `{plugins}` |
| `setPluginSettings({id, values})` | `{plugins}`; só chaves do manifesto, até 500 caracteres |
| `removePlugin({id})` | `{plugins}` |
| evento `pluginsChanged` | `{plugins}` |

Em `setPluginSettings`, valor vazio apaga o campo e chave não enviada fica como está. Um download interrompido porque o plugin foi desligado volta para a fila sem gastar tentativa. Em redirecionamento 301, 302 ou 303, `POST` vira `GET`.

A prévia por endereço segue as regras de rede acima, exceto a lista `hosts`: aceita qualquer servidor público `https`. `updateOf` só aceita um pacote com o mesmo `id`. `token` é o SHA-256 do texto do pacote. Um pacote cujo `code` não carrega, ou que não implementa as `capabilities` declaradas (`__openfy.ready()`), é recusado na prévia com `INVALID_INPUT`. Os tipos estão em `src/plugins/types.ts`. O valor de um campo `secret` nunca volta para a interface: só se está preenchido. Se uma atualização muda um campo de secreto para comum, ou o contrário, o valor guardado é descartado.

`newHosts` traz cada servidor da versão nova que a instalada não alcança. `*.a.com` não está coberto por `a.com`, nem `a.com` por `*.a.com`; `x.a.com` e `*.x.a.com` estão cobertos por `*.a.com`.

Mensagens de validação de `check` chegam à interface em `data.detail`, com o código `INVALID_INPUT`.

## Downloads sem plugin

A fila não começa músicas enquanto não há plugin ligado com `audio`: elas continuam na fila. Ligar um plugin retoma a fila.
