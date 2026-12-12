# Quadra La Rochelle

App para os moradores do condomínio reservarem a quadra de tênis. Funciona como uma agenda compartilhada: quem reserva aparece na hora para todos os apartamentos, e o app não deixa dois horários se sobreporem.

Funciona no navegador do celular e do computador, e pode ser instalado na tela de início (iPhone: Safari → Compartilhar → Adicionar à Tela de Início).

## Regulamento (em `public/rules.js`)

- Quadra aberta das 07:00 às 22:00, em blocos de 30 minutos.
- Sábado e domingo: no máximo 1 hora por pessoa no dia.
- Segunda a sexta: até 2 horas por pessoa no dia.
- Dá para reservar para qualquer data futura.
- Tolerância de 10 minutos: depois disso, o horário fica livre para outro morador.
- Reserva fixa semanal (ex.: toda segunda 19h) vale até 31 de dezembro; todo 1º de janeiro as fixas recomeçam do zero. Cada semana segue as regras acima.
- Cada pessoa cria um acesso com nome, andar e senha. Só quem fez a reserva pode alterar ou cancelar.

Para mudar uma regra, troque o número em `public/rules.js`. O app e o servidor usam o mesmo arquivo.

## Como está feito

- **Telas** (`public/`): HTML, CSS e JavaScript simples, sem etapa de build.
- **Servidor** (`src/worker.js`): um Cloudflare Worker que guarda as reservas num banco D1 e confere as regras de novo antes de gravar. A gravação só acontece se o horário ainda estiver livre, então duas pessoas reservando ao mesmo tempo não geram conflito.
- **Banco** (`migrations/`): tabela criada pelo Wrangler.
- O app atualiza sozinho a cada 15 segundos e quando volta para a tela.

Senhas (`src/auth.js`): guardadas só como hash PBKDF2 com sal; 5 senhas erradas seguidas travam o cadastro por 10 minutos. A agenda é aberta para qualquer pessoa ver; reservar, alterar e cancelar pedem entrar com senha.

## Rodar no computador

```sh
npm install
npm run db:migrate:local
npm run dev        # abre em http://localhost:8787
npm test
```

## Colocar no ar

Passo a passo para quem não programa: [docs/INSTALACAO.md](docs/INSTALACAO.md).
Resumo: crie os segredos `CLOUDFLARE_API_TOKEN` e `CLOUDFLARE_ACCOUNT_ID` no GitHub; cada push na `main` publica sozinho pelo GitHub Actions, criando o banco D1 na primeira vez.

## Administração

O administrador é o **Damião** (zelador). Ele entra pela mesma tela de login dos moradores, em
"Já tenho senha": escreve **Damião** no nome (o campo do andar some) e a **senha de administrador** (maiúsculas e espaços não importam).
O app reconhece e abre o modo administrador. Esse login não funciona como morador, e ninguém mais
consegue criar um cadastro com o nome Damião. No modo administrador dá para:

- bloquear horários (manutenção, limpeza, evento), inclusive toda semana;
- cancelar ou mudar qualquer reserva (o morador recebe um aviso no celular se a reserva for cancelada);
- apagar a senha de um morador que esqueceu, para ele fazer o "Primeiro acesso" de novo.

A senha de administrador não fica no código: só o hash dela, em `ADMIN_CODE_HASH` no `wrangler.jsonc`.
Para trocar, gere um novo hash PBKDF2-SHA256 (100.000 iterações, formato `sal:hash` em hexadecimal).

## Avisos no celular

Em "Meus jogos", cada morador ativa os lembretes. O app avisa 15 minutos antes de cada jogo e, se a
pessoa tocar em "Me avise se esse horário liberar" numa reserva de outra pessoa, avisa quando ela for
cancelada. No iPhone os avisos só funcionam com o app adicionado à Tela de Início.
