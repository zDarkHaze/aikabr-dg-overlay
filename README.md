# AIKABR DG Overlay

Um painel arrastável para acompanhar sessões de dungeon no **Aika Online Brasil**. O projeto foi criado para responder a duas perguntas durante o farm: quanto tempo passou desde a primeira DG e quanto vale o loot catalogado que entrou no inventário.

[**Baixar o executável portátil para Windows x64**](https://github.com/zDarkHaze/aikabr-dg-overlay/releases/latest)

<img src="docs/overlay.png" width="420" alt="Overlay com relógio, DGs por hora, valores para Leopold e cidade de 10%, ping e histórico por rodada.">

*Prévia do histórico com dados simulados.*

## O que o painel mostra

- **Sessão** — o relógio começa na primeira entrada observada e continua entre as rodadas. Leopold (0%) e a outra cidade (10%) mostram o valor de venda estimado acumulado na sessão.
- **DGs por hora** — número de saídas reconhecidas dividido pelo tempo desde a primeira entrada, incluindo os intervalos. Uma saída reconhecida conta como uma rodada encerrada, inclusive se você sair antes do objetivo final.
- **Histórico** — tempo e valor estimado por rodada, incluindo a DG em andamento. Uma rodada interrompida fica identificada no histórico.
- **Ping TCP** — mediana de amostras recentes do tempo entre um segmento enviado pelo jogo e a confirmação do servidor. A estimativa usa os pacotes da própria conexão do jogo.

## Como usar

1. Baixe o arquivo `AIKABR-DG-Overlay-…-win-x64.exe` na [página de versões](https://github.com/zDarkHaze/aikabr-dg-overlay/releases).
2. Abra o jogo e o overlay. Clique em **Ativar captura** e autorize o auxiliar no aviso do Windows.
3. Entre na DG com a captura ativa. Arraste o cabeçalho para mover o painel e clique em **Histórico** para ver as rodadas.

O portátil inclui o Electron, o auxiliar, o decoder e o catálogo. Em tela cheia exclusiva, altere o jogo para janela ou janela sem bordas para ver o painel. A distribuição foi testada no Windows 11 x64.

## Como funciona e quais dados lê

O auxiliar identifica o processo `AIKABR.exe` e a sua conexão IPv4/TCP. Ele observa o tráfego passivamente pelo Packet Monitor nativo do Windows, com Winsock como alternativa, e repassa os dados selecionados ao Electron por um pipe local. O decoder remonta o fluxo e verifica o checksum dos registros recebidos. [Packet Monitor](https://learn.microsoft.com/pt-br/windows/win32/pktmon/pktmon-reference) · [Controles Winsock](https://learn.microsoft.com/en-us/windows/win32/winsock/winsock-ioctls)

| Finalidade | Dados usados pelo painel |
| --- | --- |
| Selecionar a conexão | Nome e ID do processo, início do processo, endereços e portas da conexão TCP selecionada. |
| Delimitar a DG | Estados de grupo e de instância, confirmação de entrada e, como sinal auxiliar, a mensagem do sistema sobre aceitar a entrada. |
| Medir o loot | Posição no inventário, ID do item, referência da pilha e quantidade. O painel soma aumentos observados de itens do [catálogo local](catalog.json). |
| Calcular o ping | Número de sequência, confirmação TCP, tamanho e horário dos segmentos. Dos envios do cliente, o auxiliar repassa apenas metadados TCP ao painel. |

O tráfego recebido é processado em memória. O overlay não injeta DLLs, não altera a memória do jogo, não envia pacotes ao servidor e não automatiza ações. Em `%APPDATA%\aikabr-dg-overlay`, ele guarda a posição do painel e o resumo da sessão, incluindo totais e voltas. A distribuição não grava capturas brutas nem envia telemetria.

O valor em gold é uma projeção de venda com os preços unitários do catálogo e as taxas de 0% e 10%. O painel não lê o saldo da carteira, preços ao vivo ou detalhes de leilão. A captura pode começar sem o saldo inicial de uma pilha, perder eventos ou encontrar uma versão diferente do protocolo. Nessas situações, confira os valores no jogo. Um total marcado como parcial usa os aumentos que o painel conseguiu observar.

Ao usar **Sair do grupo** dentro da DG, a volta fecha quando o servidor confirma a saída. O relógio principal continua medindo a sessão, e o tempo da volta fica fixo no rodapé e no Histórico. Se a captura foi ativada no meio da DG, o painel avisa quando observa a saída sem ter registrado a entrada. Nesse caso, o tempo e a volta ficam fora da contagem.

## Riscos e responsabilidade

Este é um projeto independente, sem afiliação ou aprovação oficial. Consulte as regras vigentes do servidor antes de usar. Ferramentas de terceiros podem gerar restrições de conta se seu uso contrariar essas regras, mesmo quando a leitura é passiva.

A captura precisa da autorização de administrador do Windows para o auxiliar. O executável público não tem assinatura digital. Baixe-o pela página de versões deste repositório e, se quiser confirmar a integridade do arquivo, compare o SHA-256 com o publicado junto à versão.

**Use por sua conta e risco.** O software é fornecido como está. Na medida permitida pela legislação aplicável, o autor não oferece garantias nem assume responsabilidade por sanções de conta, perda de dados, danos ou outros efeitos decorrentes do uso.

## Compilar e testar

No Windows x64, use Node.js 24, npm, PowerShell e o compilador do .NET Framework disponível no Windows.

```powershell
npm ci
npm test
npm run test:window
npm run portable
```

A compilação gera o portátil em `dist/`. Para executar em desenvolvimento, use `npm run stage` seguido de `npm start`. Os testes públicos usam dados sintéticos.
