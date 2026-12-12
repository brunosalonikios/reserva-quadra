# Como colocar o app da quadra no ar

Você já fez isso uma vez para o app do Luke, então a conta na Cloudflare já existe. Leva uns 5 minutos.

## 1. Pegar o ID da conta

1. Entre em [dash.cloudflare.com](https://dash.cloudflare.com) e abra **Compute (Workers)** → **Workers & Pages**.
2. Olhe a barra de endereço: `dash.cloudflare.com/CODIGO/workers-and-pages`. O código comprido é o **Account ID**. Copie.

## 2. Criar uma chave de acesso (token)

A chave do app do Luke só aparece uma vez, então o mais fácil é criar outra:

1. Abra [dash.cloudflare.com/profile/api-tokens](https://dash.cloudflare.com/profile/api-tokens) e toque em **Create Token**.
2. No modelo **Edit Cloudflare Workers**, toque em **Use template**.
3. Em **Permissions**, toque em **+ Add more** e adicione: **Account** → **D1** → **Edit**.
4. Em **Account Resources**, escolha a sua conta. Em **Zone Resources**, deixe **All zones**.
5. Toque em **Continue to summary** e depois em **Create Token**. Copie o token.

## 3. Guardar os segredos no GitHub

1. Abra [github.com/brunosalonikios/reserva-quadra/settings/secrets/actions](https://github.com/brunosalonikios/reserva-quadra/settings/secrets/actions).
2. Toque em **New repository secret** duas vezes:

| Name | Secret |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | o token do passo 2 |
| `CLOUDFLARE_ACCOUNT_ID` | o ID do passo 1 |

## 4. Publicar

1. Abra o pull request e toque em **Merge pull request** → **Confirm merge**.
2. O GitHub publica sozinho. Acompanhe em [Actions](https://github.com/brunosalonikios/reserva-quadra/actions): quando **Publicar app** ficar verde (uns 2 minutos), o app está no ar.
3. O endereço vai ser **https://reserva-quadra.brunosalonikios1.workers.dev** (também aparece no passo **Publicar** da execução).

Depois disso, toda mudança aprovada no GitHub é publicada sozinha.

## 5. Mandar para os vizinhos

Mande o link no grupo do condomínio. Cada pessoa:

1. Abre o link (no iPhone, pelo Safari).
2. A agenda abre direto, para qualquer pessoa ver. Para reservar, toca num horário livre: na primeira vez, toca em **Primeiro acesso** e cria uma senha com nome e andar; nas próximas, entra em **Já tenho senha**.
3. Se quiser o ícone da bolinha na tela: Compartilhar → **Adicionar à Tela de Início**.

## Como funciona no dia a dia

- **Agenda**: toque num horário livre e arraste a alça para baixo para escolher a duração (no computador, é só clicar e arrastar). Depois toque na seleção para confirmar. Na tela de confirmação dá para ajustar o horário e a duração também. Sábados e domingos aparecem em cor de saibro e aceitam no máximo 1 hora por pessoa.
- **Reserva fixa**: na confirmação, marque **Repetir toda segunda** (ou o dia escolhido) e ela vale toda semana até 31 de dezembro. Todo 1º de janeiro as reservas fixas recomeçam do zero. Se alguma semana já estiver ocupada, o app reserva as outras e avisa quais ficaram de fora.
- Toque numa reserva para ver quem marcou. Se for sua, dá para **alterar o horário** ou **cancelar**. A dos outros só quem marcou pode mexer.
- **Meus jogos**: suas próximas reservas. Numa reserva fixa, dá para cancelar só um dia ou aquele dia e os próximos.
- **Regulamento**: as regras da quadra e o botão para compartilhar o link.
