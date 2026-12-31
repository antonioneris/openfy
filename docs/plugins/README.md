# Criar um plugin para o OpenFy

O OpenFy é um player: toca e organiza as músicas que você já tem. Um plugin acrescenta uma fonte de música, com busca, álbuns, playlists e download. O mesmo arquivo funciona no computador, no Android e no iPhone.

O OpenFy não traz, não indica e não verifica plugins de terceiros. Quem cria um plugin responde pelo que ele acessa; quem instala responde pelo uso. Acesse só conteúdo que você tem direito de acessar.

## Comece pelo modelo

A pasta [`modelo`](modelo) é um plugin completo, com cerca de 100 linhas, que busca álbuns livres no Internet Archive.

```bash
node scripts/plugin.mjs run docs/plugins/modelo search "piano"
```

```bash
node scripts/plugin.mjs pack docs/plugins/modelo
```

O segundo comando cria um arquivo `.openfy-plugin`. No app, abra **Configurações → Plugins → Escolher arquivo**.

## Os dois arquivos

### `manifest.json`

| Campo | Regra |
|---|---|
| `id` | letras minúsculas, números, `.` e `-`; não muda entre versões |
| `name`, `author`, `description` | o que a pessoa vê antes de instalar |
| `version` | `1.0.0`, sempre três números |
| `apiVersion` | `1` |
| `capabilities` | as funções que o plugin tem: `search`, `suggest`, `artist`, `collection`, `link`, `audio` |
| `hosts` | os únicos sites que ele acessa, como `exemplo.com` ou `*.exemplo.com` (todos os nomes abaixo) |
| `settings` | opcional: campos que a pessoa preenche, `{key, label, help, secret}` |
| `homepage`, `updateUrl` | opcionais; `updateUrl` aponta para o `.openfy-plugin` mais novo |

### `plugin.js`

```js
openfy.plugin({
  async search({ query }, { fetch, settings }) {
    const answer = await fetch('https://exemplo.com/busca?q=' + encodeURIComponent(query));
    if (answer.status !== 200) throw openfy.error('INTERRUPTED', 'status ' + answer.status);
    return { songs: JSON.parse(answer.text).map(toSong) };
  },
});
```

É JavaScript puro (ES2019), em um arquivo só. **Não existem** `window`, `require`, `import`, `URL`, `TextEncoder`, `setTimeout`, `crypto`, `eval`, `new Function` nem armazenamento. O que existe:

- `fetch(endereço)` ou `fetch({url, method, headers, body})`, no segundo argumento de cada função. Responde `{status, url, headers, text}` para qualquer status HTTP. `body` é texto. Não há cookies.
- `settings`: os valores preenchidos pela pessoa.
- `openfy.error(código, detalhe)`: cria um erro que o app sabe explicar.
- `openfy.base64(texto)`.

Variáveis do arquivo continuam na memória entre chamadas, até o app fechar ou o plugin mudar.

## Funções

Toda função pode ser `async`. Campos opcionais podem faltar; o que vier fora do formato é descartado.

| Função | Recebe | Devolve |
|---|---|---|
| `search` | `{query}` | `{songs, artists, albums, playlists, failed}` |
| `suggest` | `{query}` | `{suggestions: [texto], artists}` |
| `artist` | `{id}` | `{name, images, songs, albums}` |
| `collection` | `{id}` | `{type: 'album' ou 'playlist', name, artist, images, year, tracks, skipped, truncated}` |
| `link` | `{url}` | `{type: 'album', 'playlist' ou 'artist', id}`, `{message}` se conhece mas não pode abrir, ou `null` |
| `audio` | `{id, title, artist, album, duration, formats}` | `{url, format, headers, size, version, duration}` |

Peças:

- **música:** `{id, title, artist: {id, name}, album, duration, images}`, com a duração em segundos.
- **artista, álbum e playlist:** `{id, name, artist, images}`.
- **imagem:** `{url, width, height}`.

`failed` lista as partes da busca que falharam quando outras deram certo.

### Identificadores

Só letras, números, `_` e `-`: até 48 caracteres para música, até 80 para o resto. O app usa o da música como nome de arquivo e para saber o que já foi baixado, então ele precisa ser **sempre o mesmo para a mesma música**. Se os da sua fonte forem curtos ou só números, ponha um prefixo.

### Áudio

- `format`: `m4a` ou `mp3`, dentro de `formats`.
- `url`: `https`, em um site de `hosts`. O app baixa em partes (`Range`) e pede `audio` de novo se o endereço vencer.
- `headers`: opcional, enviados junto.
- `version`: opcional, um número que muda se o arquivo for outro (outra qualidade, por exemplo).

### Erros

| Código | Quando usar |
|---|---|
| `UNAVAILABLE` | não existe mais, é privado ou pago |
| `RATE_LIMITED` | o serviço pediu para esperar |
| `INTERRUPTED` | falha passageira; o app tenta de novo |
| `UNSUPPORTED_FORMAT` | não há `m4a` nem `mp3` |
| `EXTRACTOR_OUTDATED` | a resposta mudou de formato; é também o que o app usa para qualquer erro sem código |

## Limites

- 180 segundos e 400 pedidos por chamada, 8 pedidos ao mesmo tempo.
- Resposta de até 16 MB; código de até 1 MB.
- Só um plugin fica ligado por vez.

## Regras

O plugin não vê arquivos, biblioteca nem outros plugins. O app mostra os sites de `hosts` antes de instalar e avisa quando uma atualização pede sites novos.

Como cada plataforma executa um plugin: [hospedeiro.md](hospedeiro.md).
