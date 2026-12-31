# OpenFy com plugins: estratégia

## Objetivo

O OpenFy passa a ser só um player: toca, organiza, mostra letras, edita e tem o modo guitarrista. Buscar e baixar de serviços externos vira trabalho de plugins, que a pessoa instala em **Configurações → Plugins**. Este repositório traz o player, a documentação e um modelo de plugin; plugins de serviços ficam fora dele.

O mesmo plugin funciona no desktop, no Android e no iPhone.

## O que é um plugin

Um arquivo `.openfy-plugin` de texto (JSON) com duas partes:

- `manifest`: `id`, `name`, `version`, `apiVersion`, `author`, `description`, `capabilities` e `hosts` (os sites que ele pode acessar).
- `code`: JavaScript puro, sem Node, sem DOM e sem código nativo.

Instala por arquivo ou por endereço HTTPS. Antes de instalar, o app mostra o autor, as funções e os sites que o plugin acessa.

### Por que JavaScript

O iPhone não carrega código nativo baixado depois da instalação, e cada plataforma tem hoje um motor diferente (yt-dlp, NewPipeExtractor, Swift). JavaScript roda nas três sem servidor.

No Stremio, um add-on é um servidor HTTP que responde JSON. Aqui isso obrigaria cada pessoa a manter um servidor. O manifesto e a ideia de capacidades vêm de lá; a execução é local.

### Isolamento

O plugin não acessa rede, arquivos nem a biblioteca. Ele pede, o app confere e executa, e o plugin continua com a resposta. O contrato completo está em [hospedeiro.md](hospedeiro.md).

| Plataforma | Onde o `plugin.js` roda |
|---|---|
| Desktop | Janela oculta em sandbox, com a rede bloqueada |
| Android | `androidx.javascriptengine` (processo separado); a confirmar no aparelho na etapa 1 |
| iPhone | JavaScriptCore |

O app limita tempo, memória, número e tamanho dos pedidos, só aceita HTTPS nos sites do manifesto, sem cookies, e valida cada resultado.

### Capacidades (versão 1)

| Capacidade | Entrada | Saída |
|---|---|---|
| `search` | texto | músicas, artistas, álbuns, playlists |
| `suggest` | texto | sugestões |
| `artist` | ID | artista, músicas, álbuns |
| `collection` | ID | álbum ou playlist com as faixas |
| `resolveLink` | endereço colado | lista de faixas (YouTube, Spotify) |
| `audio` | ID, título, artista e duração | endereço, formato, tamanho e cabeçalhos |

## O que fica e o que sai

**Fica no player, sem citar serviço:** reprodução, biblioteca, equalizador, modo guitarrista, widgets, Android Auto, letras, fila de downloads, gravação dos arquivos, capas e etiquetas (FFmpeg no desktop).

**Vai para o plugin:** todo endereço, formato de ID e leitura de páginas do YouTube e do Spotify.

**Sai do projeto:** yt-dlp, `ytmusic-api`, `spotify-url-info`, NewPipeExtractor e `YouTube.swift`. Sem o NewPipeExtractor, o APK deixa de precisar da GPL-3.0; conferir as demais dependências antes de mudar a licença no README.

**Sincronizar playlists:** fica no player. Ele guarda a lista e marca o que falta. Com um plugin instalado, aparece "Baixar as que faltam"; sem plugin, a pessoa pode associar um arquivo próprio.

**Sem nenhum plugin:** busca só na biblioteca, sem botões de download nem prateleiras de sugestões externas, no app e no carro.

**Quem já usa:** músicas, playlists, letras e preferências continuam. Downloads pendentes esperam um plugin em vez de se perderem.

## Etapas

Cada etapa termina com testes, crítica e o app funcionando.

1. **Motor.** Contrato, validação, execução isolada nas três plataformas e um plugin de exemplo só para testes. Confirmar no Android real.
2. **Primeiro plugin**, em pasta própria fora deste repositório, com o que o app já sabe fazer hoje.
3. **Aba Plugins.** Instalar, ver permissões, ativar, atualizar e remover.
4. **Troca.** Telas, fila de downloads, Android Auto e desktop passam a usar o plugin; os motores antigos saem. Playlist mostra o que falta.
5. **Documentação e modelo** para criar plugins, com um exemplo mínimo e um verificador.
6. **Teste completo** no Mac, no Mi 8 Lite e no iPhone 15; depois, versão 2.0.

## Provado e em aberto

Provado em 31/12/2026, no Mac: um `plugin.js` sem acesso à rede buscou músicas, resolveu o áudio M4A e o app leu o começo do arquivo, usando só pedidos conferidos pelo hospedeiro.

Em aberto:

- Isolamento no Android em aparelhos com WebView antiga ou anterior ao Android 8.
- Desktop sem yt-dlp: hoje ele cobre mais formatos e se atualiza sozinho. No plugin, uma mudança no serviço pede uma versão nova do plugin, não do app.
- Android passa a baixar só M4A; as músicas WebM já baixadas continuam tocando.
