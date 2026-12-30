<div align="center">
  <img src="docs/assets/openfy-banner.svg" alt="OpenFy — sua música, do seu jeito" width="100%">
</div>

<div align="center">

[![Release](https://img.shields.io/github/v/release/antonioneris/openfy?style=flat-square&color=7c3aed)](https://github.com/antonioneris/openfy/releases/latest)
[![CI](https://github.com/antonioneris/openfy/actions/workflows/ci.yml/badge.svg)](https://github.com/antonioneris/openfy/actions/workflows/ci.yml)
[![Electron](https://img.shields.io/badge/Electron-36-47848f?style=flat-square&logo=electron&logoColor=white)](https://www.electronjs.org/)
[![Platforms](https://img.shields.io/badge/macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-available-22c55e?style=flat-square)](#instalação)
[![License](https://img.shields.io/badge/license-MIT-f59e0b?style=flat-square)](LICENSE)

**Um player desktop para ouvir sua biblioteca local, descobrir músicas, baixar faixas e transmitir para a TV — sem depender de uma assinatura.**

[Instalação](#instalação) · [Recursos](#recursos) · [Primeiros passos](#primeiros-passos) · [Desenvolvimento](#desenvolvimento) · [Contribuir](#contribuindo)

</div>

---

## Por que o OpenFy?

Sua biblioteca musical deve abrir instantaneamente e continuar sendo sua. O OpenFy indexa os arquivos em um banco SQLite local, reutiliza esse cache nas próximas execuções e só reprocessa o que realmente mudou. Busca, downloads, playlists, letras e transmissão ficam reunidos em uma interface desktop feita para bibliotecas grandes.

<table>
  <tr>
    <td width="33%"><strong>⚡ Biblioteca instantânea</strong><br>Abre pelo cache SQLite e verifica mudanças em segundo plano, sem reler metadados de todas as músicas.</td>
    <td width="33%"><strong>🔒 Arquivos sob seu controle</strong><br>Músicas, banco, playlists e ferramentas auxiliares permanecem no computador do usuário.</td>
    <td width="33%"><strong>📺 Chromecast integrado</strong><br>Descobre dispositivos na rede e transmite áudio, capa, estado do player e letras sincronizadas.</td>
  </tr>
  <tr>
    <td><strong>⬇️ Downloads completos</strong><br>Busca no YouTube Music, importa links do Spotify e organiza áudio, capa, metadados e letras.</td>
    <td><strong>🧰 Zero instalação manual</strong><br>FFmpeg, FFprobe e yt-dlp são baixados para a pasta privada do app conforme sistema e arquitetura.</td>
    <td><strong>🎛️ Player de verdade</strong><br>Fila, aleatório, repetição, favoritos, histórico, mini player, tela cheia e mixtapes locais.</td>
  </tr>
</table>

## Visão geral

```mermaid
flowchart LR
    A["Pastas de música"] --> B["Manifesto de arquivos"]
    B --> C{"Algo mudou?"}
    C -->|Não| D["Abrir cache SQLite"]
    C -->|Sim| E["Atualizar somente as mudanças"]
    D --> F["Biblioteca OpenFy"]
    E --> F
    G["YouTube Music / Spotify"] --> H["yt-dlp + FFmpeg privados"]
    H --> F
    F --> I["Player local"]
    F --> J["Chromecast / Smart TV"]
```

- Reproduz MP3, M4A, FLAC, OGG, WAV e AAC.
- Organiza músicas por artista, álbum, gênero, pasta, favoritos e histórico.
- Mantém playlists e estatísticas em SQLite local.
- Lê letras LRC e letras embutidas, com acompanhamento sincronizado.
- Pesquisa músicas, álbuns e playlists no YouTube Music.
- Resolve links de faixas, álbuns e playlists do Spotify.
- Baixa áudio com capa, tags e letra sem exigir FFmpeg ou yt-dlp global.
- Cria Supermix, Descobertas e mixes por gênero e década.
- Oferece mini player, fila, modo tela cheia e controles multimídia.
- Descobre Chromecasts por mDNS e oferece uma página para AirPlay/Smart TV.

## Instalação

Não é necessário instalar Node.js, FFmpeg ou yt-dlp para usar o aplicativo. Baixe o pacote do seu sistema em [Releases](https://github.com/antonioneris/openfy/releases/latest).

| Sistema | Pacote | Arquitetura |
|---|---|---|
| macOS | `.dmg` | Intel e Apple Silicon |
| Windows | instalador NSIS ou portátil `.exe` | x64 |
| Linux | `.AppImage` ou `.deb` | x64 |

Cada release publica `SHA256SUMS.txt` para conferência dos arquivos. Os builds ainda podem apresentar um aviso do sistema operacional enquanto não houver assinatura e notarização oficiais.

### Ferramentas privadas do player

Na primeira abertura, o OpenFy detecta sistema e arquitetura e baixa os binários oficiais compatíveis:

- `yt-dlp`, a partir dos releases oficiais do projeto;
- `ffmpeg` e `ffprobe`, a partir dos binários estáticos publicados no GitHub.

Eles ficam em `userData/bin`, a pasta privada da aplicação. O OpenFy não instala pacotes globalmente, não altera o `PATH` e sempre executa os binários desse diretório conhecido.

## Modo guitarrista (Android e iPhone)

Ative em **Configurações → Integrações**. O player ganha dois controles:

- **A-B:** toque em **Marcar A** e depois em **Marcar B** para repetir o trecho até você desligar. Dá para ajustar cada ponto de 0,1 em 0,1 segundo. O trecho é esquecido ao trocar de música.
- **Tom:** de −12 a +12 semitons, sem mudar a velocidade. Para tocar em Ré uma música em Si, use +3. O tom vale para todas as músicas até você mudar.

No Android, há uma pausa curta ao voltar do B para o A (cerca de 0,3 segundo em um Mi 8 Lite). No iPhone, a emenda não tem pausa.

## Android Auto

O OpenFy aparece na tela do carro com a sua biblioteca: músicas, playlists e curtidas. Pelo carro dá para tocar, curtir, buscar na biblioteca e na internet e baixar músicas. O que for curtido ou baixado no carro aparece no app quando ele for aberto.

Como o app é instalado fora da Play Store, é preciso liberar uma vez:

1. No telefone, abra as configurações do Android Auto.
2. Toque 10 vezes em **Versão** para liberar as configurações de desenvolvedor.
3. No menu de três pontos, abra **Configurações do desenvolvedor** e marque **Fontes desconhecidas**.
4. Reconecte o telefone ao carro.
5. Em **Personalizar tela de apps**, marque o **OpenFy**.

O botão de letra, no player do carro, mostra o verso que está sendo cantado no lugar do nome do artista. Ele só aparece nas músicas com letra sincronizada e começa desligado; a escolha fica salva. Com a letra ligada, o verso também aparece na notificação do telefone. Use com o carro parado ou no banco do passageiro.

Limites:

- Só Android Auto. No iPhone, não há um app do OpenFy no CarPlay: veja [iPhone](#iphone-experimental).
- Buscar na internet e baixar usam a internet do telefone e têm os mesmos limites descritos abaixo.
- O carro mostra a biblioteca como estava na última vez que o app foi aberto, mais o que foi baixado no próprio carro. Abra o app depois de importar músicas.
- A aparência das telas do carro é definida pelo Android Auto.

## iPhone (experimental)

O app do iPhone tem as mesmas telas do Android: busca e download do YouTube Music, álbuns e playlists, biblioteca, pasta de músicas, cópia de segurança, equalizador, timer e letras. Ele não está na App Store nem nas Releases: você o instala com o seu Mac e a sua conta da Apple, que pode ser a gratuita.

Você precisa de um Mac com Xcode 26 ou mais novo, Node.js 22, CocoaPods e um iPhone com iOS 15 ou mais novo.

1. Prepare o projeto:

   ```bash
   npm ci && npm run build && npx cap sync ios && npx cap open ios
   ```

2. No Xcode, em **Settings → Accounts**, entre com a sua conta da Apple.
3. No projeto **App**, em **Signing & Capabilities**, escolha o seu time e troque o **Bundle Identifier** por um seu, como `com.seunome.openfy`. Faça o mesmo no alvo **OpenFyWidget** (`com.seunome.openfy.widget`) e troque o grupo `group.com.openfy.player` nos dois alvos e em `WidgetSnapshot.swift`.
4. Ligue o iPhone no cabo, confie no computador e ative **Ajustes → Privacidade e Segurança → Modo de Desenvolvedor**.
5. Escolha o iPhone na barra do Xcode e clique em **Run**. Na primeira vez, autorize o desenvolvedor em **Ajustes → Geral → VPN e Gerenciamento de Dispositivo**.

Limites:

- **Validade:** com a conta gratuita, o app para de abrir depois de 7 dias. Instale de novo por cima, sem apagar o app, e a biblioteca continua lá.
- **Downloads em segundo plano:** o iOS suspende o app pouco depois de você sair dele, a não ser que uma música esteja tocando. A fila continua quando você voltar ao app.
- **Widgets:** há três, para iOS 17 ou mais novo: player, modo guitarrista e atalhos. No CarPlay (iOS 26 ou mais novo), escolha-os em **Ajustes → Geral → CarPlay → seu carro → Widgets**; os botões dependem de uma tela sensível ao toque.
- **Carro:** não há um app do OpenFy no CarPlay, que exige uma autorização da Apple. A música aparece na tela **Reproduzindo**, com os controles. Em **Configurações → Reprodução**, dá para mostrar ali o verso que está sendo cantado.
- A busca e o download têm os mesmos limites do Android, descritos abaixo.

O app do iPhone não usa o NewPipeExtractor: a busca e o download são código próprio, em Swift, sob a licença MIT.

## Android: downloads do YouTube Music (experimental)

No APK Android, a busca e o download do YouTube Music estão **em fase experimental**. O YouTube muda com frequência: a busca ou o download podem parar de funcionar até o app ser atualizado, e algumas músicas falham (indisponíveis, pagas, restritas por idade ou região). O app não faz login, não usa contas nem cookies do navegador e não tenta contornar verificações anti-robô, DRM ou conteúdo pago. Nas buscas e nos downloads, o extrator envia apenas um cookie anônimo de consentimento e um identificador de visitante gerado pelo próprio YouTube.

- **Busca:** mostra músicas, artistas, álbuns e playlists (a primeira página de cada). Na página de um artista, as músicas e os álbuns vêm de uma busca pelo nome dele, então não são a discografia completa.
- **Álbuns e playlists:** dá para abrir e baixar inteiros, com todas as páginas, na ordem original. Só funcionam os **públicos ou não listados**: os privados, "Curtidas", "Assistir mais tarde" e os mixes gerados pelo YouTube (ids que começam com `RD`) não abrem. Vídeos removidos, privados, pagos, só para membros, ao vivo ou repetidos ficam de fora e são contados na tela. O limite é de 5.000 faixas por lista e 10.000 downloads na fila.
- **Download:** até duas músicas ao mesmo tempo, na ordem da fila. Se a conexão cair, o app tenta de novo sozinho (até 4 tentativas, com esperas cada vez maiores). Se o YouTube limitar os pedidos, a fila inteira pausa (1, 5 e depois 15 minutos) e, se o limite continuar, os downloads falham. Se faltar espaço, a fila para. Uma música indisponível não interrompe as outras.
- **Segundo plano:** os downloads continuam com o app fechado ou a tela apagada, com uma notificação de progresso (por álbum ou playlist, "12 de 40") e o botão de cancelar. Se o sistema encerrar o app, a fila continua quando você o abrir de novo. Em esperas longas com a tela apagada, a nova tentativa pode atrasar até o aparelho acordar ou o app ser aberto. No Android 15 ou mais novo, o sistema limita esse trabalho a 6 horas por dia; abrir o app reinicia a contagem.
- **Para descobrir:** o Início sugere músicas novas com até três buscas por dia. Só o nome de artistas da sua biblioteca é enviado ao YouTube; o histórico e as indicações ficam no aparelho.
- **Notificações:** no Android 13 ou mais novo, o app pede a permissão no primeiro download. Se você negar, o download funciona do mesmo jeito, só sem o aviso na barra.
- **Capa e letra:** a capa vem dos servidores de imagem do Google. A letra é procurada no [lrclib.net](https://lrclib.net), que recebe o título, o artista, o álbum e a duração da música. Se não houver capa ou letra, o download termina assim mesmo.
- **Importar pasta:** o seletor do sistema dá acesso à pasta e às subpastas. O app importa os arquivos de áudio e `.lrc` e lê a cópia de segurança, se houver.
- **Pasta de músicas** — Ao importar uma pasta, o OpenFy guarda a permissão para ler e gravar nela. Se ainda não houver uma pasta escolhida, o app pergunta uma vez antes do primeiro download. Em **Configurações → Biblioteca**, você pode escolher outra pasta ou recuperar o acesso.
- **Arquivos** — O app organiza os downloads em `Artista/Álbum/Título.m4a` e mantém a extensão `.webm` quando o áudio usa esse formato. Nomes repetidos recebem um número. Ao abrir o app ou escolher a pasta, os downloads antigos da área privada são copiados em segundo plano. A cópia privada só é removida depois da verificação. Se a pasta estiver indisponível ou a cópia falhar, o áudio continua no app. A desinstalação apaga os arquivos privados.
- **Cópia de segurança** — O arquivo `openfy-backup.json` guarda as playlists, favoritas, contagens e os dados das músicas, sem capas em base64. A gravação ocorre cerca de dez segundos após alterações ou ao enviar o app para segundo plano. Depois de reinstalar, escolha a mesma pasta. O OpenFy identifica os downloads pelos arquivos da pasta e importa novamente as músicas locais disponíveis. Mantenha os áudios junto do arquivo JSON. As músicas escolhidas individualmente fora da pasta precisam ser importadas de novo.
- **Reprodução** — Com a tela apagada, a notificação de mídia permite pausar, retomar, trocar de faixa e avançar na música. Desconectar o fone pausa a reprodução. O botão Voltar fecha menus e diálogos, depois retorna à tela anterior. No Início, ele minimiza o app e a música continua.

Os APKs gerados por pull requests instalam como um app separado, **OpenFy Teste**, sem tocar na biblioteca do app principal. Como cada build é assinado com uma chave nova, desinstale o OpenFy Teste anterior antes de instalar outro.

### Licença do APK e avisos de terceiros

O APK inclui o [NewPipeExtractor](https://github.com/TeamNewPipe/NewPipeExtractor), distribuído sob a **GPL-3.0-or-later**. Por isso, **o APK distribuído segue a [GPL-3.0](https://www.gnu.org/licenses/gpl-3.0.html)**. O código próprio do OpenFy continua sob a licença [MIT](LICENSE), e os pacotes de desktop não incluem o extrator.

O código-fonte correspondente a um APK é este repositório no commit ou na tag que o gerou (inclusive os scripts de build em `android/` e `.github/workflows/`), mais o código dos componentes abaixo, nas versões indicadas.

| Componente | Versão | Licença | Código-fonte |
|---|---|---|---|
| NewPipeExtractor | v0.27.2 | GPL-3.0-or-later | [tag v0.27.2](https://github.com/TeamNewPipe/NewPipeExtractor/tree/v0.27.2) |
| nanojson (fork do TeamNewPipe) | e9d656d | Apache-2.0 | [commit e9d656d](https://github.com/TeamNewPipe/nanojson/tree/e9d656ddb49a412a5a0a5d5ef20ca7ef09549996) |
| jsoup | 1.24.1 | MIT | [jhy/jsoup](https://github.com/jhy/jsoup) |
| Rhino e Rhino Engine | 1.8.1 | MPL-2.0 | [mozilla/rhino](https://github.com/mozilla/rhino) |
| Protocol Buffers (javalite) | 4.37.0 | BSD-3-Clause | [protocolbuffers/protobuf](https://github.com/protocolbuffers/protobuf) |
| JSR-305 (FindBugs) | 3.0.2 | Apache-2.0 | [findbugsproject/findbugs](https://github.com/findbugsproject/findbugs) |
| Kotlin Standard Library | 2.5.0 | Apache-2.0 | [JetBrains/kotlin](https://github.com/JetBrains/kotlin) |
| desugar_jdk_libs_nio | 2.1.5 | GPL-2.0 com Classpath Exception | [google/desugar_jdk_libs](https://github.com/google/desugar_jdk_libs) |
| Capacitor | 8 (ver `package-lock.json`) | MIT | [ionic-team/capacitor](https://github.com/ionic-team/capacitor) |
| AndroidX | ver `android/variables.gradle` | Apache-2.0 | [androidx/androidx](https://github.com/androidx/androidx) |

## Primeiros passos

1. Abra o OpenFy e escolha **Adicionar pasta**.
2. Selecione a pasta que contém suas músicas.
3. Aguarde a primeira indexação; as próximas aberturas usarão o banco local imediatamente.
4. Escolha uma faixa para iniciar a reprodução.
5. Para transmitir, clique no ícone Cast e selecione um dispositivo da mesma rede Wi-Fi.

### Importar ou baixar músicas

Abra **Buscar**, escolha a pesquisa do YouTube Music e procure pelo nome da música. Links do Spotify também podem ser colados diretamente. Antes do download, escolha a pasta de destino; o app cuidará do áudio, capa, metadados e letra disponível.

## Privacidade e segurança

- A biblioteca e as estatísticas permanecem locais.
- Caminhos autorizados são validados no processo principal antes de qualquer leitura.
- O renderer não recebe acesso direto e irrestrito ao Node.js.
- Downloads externos usam HTTPS e binários guardados na pasta privada da aplicação.
- Credenciais opcionais do Spotify ficam no armazenamento local do aplicativo.

> [!IMPORTANT]
> Pesquisas e downloads enviam os termos necessários ao YouTube Music, Spotify e serviços associados. Consulte as políticas desses serviços e respeite direitos autorais e regras locais.

## Solução de problemas

<details>
<summary><strong>A biblioteca demora ou aparece vazia</strong></summary>

Confirme que a pasta ainda existe e que o OpenFy continua autorizado a lê-la. Use **Configurações → Biblioteca → Reautorizar** quando a pasta tiver sido movida ou a permissão do sistema tiver mudado.

</details>

<details>
<summary><strong>Nenhum Chromecast aparece</strong></summary>

O computador e o dispositivo precisam estar na mesma rede, com descoberta mDNS permitida pelo roteador e firewall. Abra novamente o seletor Cast e clique em **Atualizar**.

</details>

<details>
<summary><strong>FFmpeg ou yt-dlp não foi preparado</strong></summary>

Verifique a conexão e reinicie o aplicativo. O OpenFy tentará baixar novamente apenas os binários ausentes para a pasta privada do player.

</details>

## Desenvolvimento

Requer Node.js 22 ou mais recente.

```bash
git clone https://github.com/antonioneris/openfy.git
cd openfy
npm ci
npm test -- --runInBand
npm run build
npm run electron:dev
```

Comandos principais:

| Comando | Função |
|---|---|
| `npm run electron:dev` | Compila e abre o aplicativo desktop |
| `npm run electron:dev:tools` | Abre o Electron com DevTools |
| `npm test -- --runInBand` | Executa os testes unitários |
| `npm run test:e2e` | Executa os testes Playwright |
| `npm run build` | Valida TypeScript e gera o renderer |
| `npm run electron:build` | Gera os pacotes para macOS |
| `swift test` em `ios/OpenFyCore` | Executa os testes do iPhone |

Uma tag `v*` aciona a release automática. O workflow confere se a tag é igual à versão do `package.json` e ao `versionName` do Android, roda testes unitários, build e e2e, empacota macOS, Windows, Linux e Android, gera SHA-256 e publica os artefatos no GitHub Releases.

### Assinatura do APK

Sem configuração, cada build do CI assina o APK com uma chave de debug nova, e o Android não instala uma versão por cima da outra. Para manter a mesma assinatura, o dono do repositório precisa criar uma keystore uma única vez, **fora da pasta do projeto**:

```bash
keytool -genkeypair -v -keystore openfy.keystore -alias openfy -keyalg RSA -keysize 4096 -validity 10000
base64 < openfy.keystore | tr -d '\n' > openfy.keystore.base64
```

Depois, em **Settings > Secrets and variables > Actions**, cadastre os quatro secrets:

| Secret | Conteúdo |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | conteúdo de `openfy.keystore.base64` |
| `ANDROID_KEYSTORE_PASSWORD` | senha da keystore |
| `ANDROID_KEY_ALIAS` | `openfy` |
| `ANDROID_KEY_PASSWORD` | senha da chave (igual à da keystore, se o `keytool` não pediu outra) |

- **Faça backup** da keystore e das senhas em local seguro. Se forem perdidas, não há como recuperá-las, e todos precisarão desinstalar o app para instalar uma versão nova. Apague o arquivo `.base64` depois de cadastrar.
- Nunca adicione a keystore ou as senhas ao repositório.
- A primeira versão assinada com a chave nova ainda exige desinstalar a anterior. A desinstalação apaga os dados privados. Para recuperar a biblioteca, escolha a pasta com os áudios e o arquivo `openfy-backup.json` após reinstalar.
- Os secrets são usados em pushes para `main`, em tags e em pull requests do próprio repositório. Pull requests de forks geram APK com chave de debug.
- Com os quatro secrets ausentes, o build usa a chave de debug; com apenas alguns, ou com valores errados, o build falha.

## Arquitetura

```text
Renderer (React + TypeScript)
  ├─ Contextos de biblioteca, player, fila, busca e downloads
  ├─ SQLite em WebAssembly para cache e persistência
  └─ preload.cjs: ponte IPC estritamente definida
          │
Main Process (Electron)
  ├─ IPC seguro para arquivos, banco, janelas e downloads
  ├─ Gerenciador privado de yt-dlp / FFmpeg / FFprobe
  ├─ Scanner assíncrono e cancelável de diretórios
  └─ Servidor local e descoberta Chromecast por mDNS
```

O código é organizado por domínio em `src/features`, enquanto integrações nativas ficam em `src/electron`.

## Roadmap

- [ ] Assinatura e notarização dos aplicativos publicados.
- [ ] Pacotes universais adicionais para Linux e Windows ARM64.
- [ ] Atualização automática opcional pelo próprio aplicativo.
- [ ] Mais provedores de metadados e letras.
- [ ] Sincronização opcional de playlists entre dispositivos.

Tem uma ideia? [Abra uma issue](https://github.com/antonioneris/openfy/issues/new) e descreva seu caso de uso.

## Contribuindo

Contribuições são bem-vindas — correções, testes, documentação, acessibilidade e novos recursos.

1. Faça um fork do repositório.
2. Crie uma branch: `git switch -c feat/minha-melhoria`.
3. Implemente a mudança e adicione testes.
4. Execute `npm test -- --runInBand` e `npm run build`.
5. Abra um Pull Request explicando o problema, a solução e como ela foi validada.

Não inclua credenciais, caminhos pessoais, bancos de biblioteca, músicas ou arquivos protegidos por direitos autorais.

## Licença

O código do OpenFy é distribuído sob a licença [MIT](LICENSE). O APK Android inclui o NewPipeExtractor e, por isso, é distribuído sob a GPL-3.0: veja [Licença do APK e avisos de terceiros](#licença-do-apk-e-avisos-de-terceiros).

---

<div align="center">
  Sua biblioteca, seus arquivos, seu player.
  <br><br>
  <a href="https://github.com/antonioneris/openfy">⭐ Se o OpenFy melhorou sua biblioteca, considere deixar uma estrela.</a>
</div>
