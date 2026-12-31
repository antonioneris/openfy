# Changelog

Todas as mudanças relevantes do OpenFy serão documentadas neste arquivo.

## [2.0.0] - Em preparação

### Todas as plataformas

- O OpenFy agora é um player com plugins. A busca e o download na internet saíram do app e passam a vir de plugins, instalados em Configurações > Plugins. O mesmo arquivo funciona no computador, no Android e no iPhone.
- **Ao atualizar:** as músicas, playlists e curtidas continuam como estão. Para voltar a buscar e baixar, instale um plugin.
- As playlists sincronizadas mostram as músicas que ainda faltam no aparelho.
- Guia e modelo para criar plugins em `docs/plugins`.

### Android

- O app não inclui mais o NewPipeExtractor.

## [1.4.3] - 2026-12-31

### iPhone

- Quando o YouTube recusa o resto de uma música depois do começo, a fila espera e continua sozinha, em vez de falhar pedindo para atualizar o OpenFy.

## [1.4.2] - 2026-12-30

### Android e iPhone

- Modo guitarrista, em Configurações > Integrações. No player, marque os pontos A e B para repetir um trecho da música sem parar, ajuste cada ponto de décimo em décimo de segundo e mude o tom em até 12 semitons para cima ou para baixo, sem mudar a velocidade.
- No Android Auto, os botões de A-B e de tom aparecem no player do carro.

### iPhone

- O OpenFy agora roda no iPhone: busca e download do YouTube Music, álbuns e playlists, biblioteca, pasta de músicas, cópia de segurança, equalizador, timer para dormir e letras. A instalação é feita pelo Xcode, com a sua conta da Apple: veja o README.
- A música continua com a tela apagada, com controles na tela bloqueada, na Central de Controle e na tela Reproduzindo do carro.
- Em Configurações > Reprodução, a letra pode aparecer na tela bloqueada e no carro, no lugar do nome do artista.
- Widgets para a Tela de Início e o CarPlay (iOS 17 ou mais novo; no carro, iOS 26): player, modo guitarrista e atalhos para curtidas, aleatório e uma playlist. Tocam mesmo com o app fechado.

## [1.4.1] - 2026-12-30

### Android

- Android Auto: um botão no player do carro mostra a letra. O verso que está sendo cantado aparece no lugar do nome do artista e troca junto com a música, mesmo sem internet. Vale para músicas com letra sincronizada e começa desligado.

## [1.4.0] - 2026-12-30

### Android

- Android Auto: biblioteca, playlists e curtidas na tela do carro, com busca na sua biblioteca e na internet e download de músicas direto pelo carro. Veja como ativar em Configurações > Integrações.
- Curtidas e downloads feitos no carro aparecem no app.
- A música agora toca pelo player do próprio Android: segue com o app fechado ou a tela apagada, com controles na notificação.
- Músicas importadas passam a ser guardadas como arquivos, para tocar com o app fechado.
- Escolha quantas músicas baixar ao mesmo tempo (1, 2, 4, 5 ou 8) em Configurações > Biblioteca.
- A letra só é usada quando o título, o artista e a duração são os da música.
- O app avisa quando o player não consegue tocar, em vez de ficar parado.

### Todas as plataformas

- Álbuns com o mesmo nome de bandas diferentes não se misturam mais, e um álbum com convidados aparece uma vez só. Excluir um álbum remove apenas o daquela banda.

## [1.3.1] - 2026-12-30

- Trocar a pasta agora substitui a biblioteca: ficam só as músicas da nova pasta, e os downloads passam a ir para ela. Curtidas, contagens e playlists continuam nas músicas que também estiverem na nova pasta.
- "Adicionar outra pasta" (computador) continua disponível para quem usa mais de uma, e o app avisa quando uma pasta não existe mais.
- Remover uma pasta tira também as músicas dela.
- Novo player no celular: toque em qualquer ponto da barra para abrir, com capa grande, letra, próximas músicas e artista na mesma tela.
- "Sobre" mostra a logo, a versão e as novidades.

## [1.3.0] - 2026-12-30

### Android

- Busca e download de músicas, álbuns e playlists do YouTube Music, com fila, novas tentativas e continuação em segundo plano.
- Uma pasta só para as músicas: os downloads vão para a pasta escolhida, junto com uma cópia de segurança de playlists, curtidas e contagens. Ao reinstalar, basta escolher a mesma pasta para recuperar a biblioteca.
- Assinatura fixa do APK: a partir da próxima versão, atualizar não exige mais desinstalar. Para chegar à 1.3.0 ainda é preciso desinstalar a versão anterior.
- Controles na notificação e na tela bloqueada, com o app em segundo plano.
- O botão Voltar fecha menus, tela cheia e telas antes de minimizar o app, sem parar a música.

### Todas as plataformas

- Visual e ícones em verde.
- As pastas saíram da biblioteca e do Início; a gestão delas fica em Configurações.
- Biblioteca com "Músicas curtidas", até seis itens fixados e escolha entre lista e grade.
- Timer para dormir, aleatório sem repetição e rádio da música ou do artista.
- Buscas recentes e gêneros na tela de busca.
- Playlists: adicionar várias músicas com sugestões, buscar, ordenar e avisar sobre repetidas.
- "Seu mês em música", com minutos ouvidos e mais tocadas.
- Mini player com gestos e avisos curtos com "Desfazer".
- Início com indicações pela sua escuta e reprodução automática ao fim da fila.

## [1.2.2] - 2026-12-29

- Android: as músicas importadas continuam tocando depois de fechar e reabrir o app. O áudio é copiado para dentro do app e ocupa espaço adicional.
- Android: o seletor aceita vários arquivos de uma vez e pode ser cancelado sem travar a importação.
- Android: importar mais músicas soma à biblioteca, sem duplicar nem sobrescrever arquivos de mesmo nome.
- Músicas importadas nas versões 1.2.0 e 1.2.1 voltam a tocar ao importar o mesmo arquivo novamente.
- Tocar em duas músicas em sequência rápida não faz mais a primeira substituir a segunda.
- Equalizador corrigido no celular e no desktop: os controles não ficam mais sobre os textos.
- Títulos legíveis nas telas de artista e pasta em celulares.
- Fontes incluídas no app e Google Cast carregado sem atrasar a abertura.
- Fora do desktop, o app avisa que busca na internet, downloads e integrações existem apenas na versão desktop.
- Android: barras do sistema sempre escuras e remoção das permissões de armazenamento e mídia, que não eram usadas.
- CI: assinatura fixa opcional do APK (instruções no README); a release confere a versão e roda os testes e2e antes de publicar.

## [1.2.1] - 2026-12-29

- Corrigida a tela preta no celular em pé: o player ocupava a grade e reduzia o conteúdo a 2px de largura.
- Corrigido o celular deitado, em que só uma faixa estreita do layout aparecia.
- Configurações e fila de reprodução não ficam mais cortadas em telas pequenas.
- Os botões do player não ficam mais sobre a barra de progresso em telas de até 1023px.
- Testes de regressão para celular em pé e deitado.
- O APK continua com assinatura de depuração; pode ser necessário desinstalar a versão anterior, o que apaga os dados do aplicativo.

## [1.2.0] - 2026-12-29

- Equalizador com presets e ajustes por faixa de frequência.
- Configurações organizadas em abas.
- Persistência e melhorias na sincronização da biblioteca SQLite.
- Busca mais responsiva, com debounce e proteção contra respostas antigas.
- Correções na reprodução e testes de regressão.
- CI com Ubuntu 24.04 e APK Android para testes (Capacitor 8, Android 7.0+).
- O APK de teste usa assinatura de depuração; não é uma publicação da Play Store e não garante atualização sobre instalações assinadas com outra chave.

## [1.1.0] - 2026-07-18

### Adicionado

- Binários privados e multiplataforma de yt-dlp, FFmpeg e FFprobe, baixados na primeira execução.
- Estados explícitos, progresso e cancelamento durante a indexação da biblioteca.
- Recuperação orientada quando uma pasta perde autorização.
- Métricas locais de desempenho e testes de acessibilidade e resiliência.
- Workflow de CI e releases automáticas para macOS, Windows e Linux.

### Alterado

- A biblioteca agora abre diretamente pelo cache SQLite e valida mudanças em segundo plano.
- Arquivos sem alterações não têm seus metadados processados novamente.
- O seletor de transmissão usa o ícone Cast padrão e um modal acessível.
- Busca, configurações, navegação e mensagens de estado receberam melhorias de usabilidade.

### Corrigido

- Compatibilidade entre esquemas antigos e atuais da tabela de pastas do SQLite.
- Exceção do `castv2-client` ao receber respostas Chromecast sem `status[0]`.
- Descoberta e abertura do seletor de dispositivos Chromecast.
- Validação de caminhos autorizados nas operações IPC.
