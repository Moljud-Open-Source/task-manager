# Moljud Control

Quadro de tarefas interno da Moljud: Quadro, Lista e Painel.

Este sistema **não guarda usuários, senhas nem sessões**. Tudo isso vem do [Chancela](https://github.com/NEWMOLJUD/Chancela), o cadastro de usuários da organização: a pessoa entra no Chancela (com a conta Google) e já está dentro do Moljud Control. A cada requisição o sistema pergunta ao Chancela quem é a pessoa, então sair de lá, ser desativado, mudar de papel ou perder uma permissão vale na hora.

## O que este sistema lê: `role` e as permissões `tasks.*`

As regras são as do [schema dos usuários internos da Moljud](https://github.com/NEWMOLJUD/Especificacacao-de-schema-do-usuario-interno-moljud) (prefixo deste sistema: `tasks`). Do Chancela, este sistema lê só a prop `role` e três permissões (flags), e nunca escreve nada lá:

| Prop | Tipo | O que dá aqui |
|---|---|---|
| `role` | texto, obrigatória | `administrador`, `funcionario` ou `visitante` |
| `tasks.readAll` | sim/não | Ver o quadro (e exportá-lo) |
| `tasks.complete` | sim/não | Ver o quadro, **concluir** tarefas (mover para a última coluna) e **poder ser responsável** por uma |
| `tasks.editAll` | sim/não | Ver o quadro, criar, editar, mover, concluir, comentar, arquivar e duplicar tarefas |

- **`administrador`** faz tudo, e as permissões dele são ignoradas. Só ele exclui tarefas, cria, edita, reordena e exclui colunas, e importa.
- **`funcionario` e `visitante`** fazem só o que as permissões marcadas dão. Sem nenhuma permissão `tasks.*`, a pessoa **não entra**.
- Uma permissão só vale marcada como **sim** (o booleano `true`). Desmarcada, ausente, ou com outro tipo de valor (como o texto `"true"`) é "não".
- Cada permissão já inclui ver o quadro. Fora isso, nenhuma inclui outra: `tasks.editAll` não torna ninguém responsável por tarefas. Quem edita e também deve poder ser responsável precisa de `tasks.editAll` **e** `tasks.complete`.
- `role` ausente ou com outro valor (inclusive o antigo `aprovador`) não entra. A página inicial explica o motivo.
- Permissões de outros sistemas (`finance.*`, `plataform.*` etc.) não valem aqui.

Quem pode ser responsável por uma tarefa: `administrador` e quem tem `tasks.complete`.

Nada mais é lido: nem nome, nem departamento, nem o "administrador" do próprio Chancela (ser administrador do Chancela não torna ninguém administrador daqui). O e-mail identifica a pessoa, e a parte antes do `@` aparece como nome no quadro.

### Quem pode o quê

| Ação | `administrador` | `tasks.editAll` | `tasks.complete` | `tasks.readAll` | sem permissão `tasks.*` |
|---|---|---|---|---|---|
| Ver o quadro, o histórico e exportar | sim | sim | sim | sim | não entra |
| Concluir tarefa (mover para a última coluna) | sim | sim | sim | não | não entra |
| Ser responsável por uma tarefa | sim | não* | sim | não | não entra |
| Criar, editar, mover, comentar, arquivar, duplicar, arquivar concluídas | sim | sim | não | não | não entra |
| Excluir tarefas, gerenciar colunas, importar | sim | não | não | não | não entra |

\* Só se tiver também `tasks.complete`.

### Vindo do `role` sozinho (antes das permissões)

Para cada pessoa manter o que fazia aqui:

| Antes | Depois |
|---|---|
| `administrador` | `administrador`, sem permissões |
| `aprovador` | `funcionario` + `tasks.readAll` |
| `funcionario` | `funcionario` + `tasks.complete` |
| `visitante` | `visitante` + `tasks.readAll` |

## Como configurar no Chancela

Quem administra o Chancela faz os passos 1 a 3. Quem publica este sistema faz o passo 4. A página inicial deste sistema mostra estes mesmos passos enquanto algo estiver faltando.

1. **Importe o schema dos usuários internos da Moljud** (só na primeira vez). No painel do Chancela: **Schema → Import JSON**, com o arquivo `chancela-schema.json` do [repositório do schema](https://github.com/NEWMOLJUD/Especificacacao-de-schema-do-usuario-interno-moljud). Ele cria `role` e as permissões `tasks.readAll`, `tasks.editAll` e `tasks.complete` (e as dos outros sistemas). Antes, troque para `funcionario` o `role` de quem ainda for `aprovador`: o Chancela recusa a importação enquanto alguém tiver esse valor.

2. **Cadastre este sistema como app.** Em **Apps → Criar app**, dê o nome "Moljud Control". O painel mostra a credencial (`chk_…`) **uma única vez**: copie e guarde. Depois, na tela do app:
   - Em *Permissões por prop*, marque **Ler** em `role`, `tasks.readAll`, `tasks.editAll` e `tasks.complete`, e só nelas (as permissões dos outros sistemas não são lidas aqui). Não marque Escrever.
   - Em *Poderes extras*, marque **Listar usuários**. É o que permite atribuir uma tarefa a quem ainda nunca abriu o quadro. Sem ele o sistema funciona, mas só conhece quem já entrou.
   - Em *Sites deste app*, escreva o endereço deste sistema, como `https://control.suaempresa.com`. Sem isso o Chancela não devolve ninguém para cá.
   - Marque **Permitir tokens de API pessoais**, se alguém for usar o modo API.

3. **Defina o `role` e as permissões de cada pessoa**, em **Usuários**: `role` é `administrador`, `funcionario` ou `visitante`; para quem não é `administrador`, marque `tasks.readAll`, `tasks.complete` e/ou `tasks.editAll` (tabelas acima). Quem não tiver nenhuma não entra.

4. **Cadastre os dois secrets deste sistema**: `CHANCELA_URL` (o endereço do Chancela) e `CHANCELA_API_KEY` (a credencial do passo 2). Publicando pelo Git, isso é no painel da Cloudflare: **Workers & Pages** → o Worker → **Settings** → **Variables and Secrets** → **Add**, tipo **Secret**. Os outros jeitos estão no [README](../README.md#variáveis-de-ambiente).

   Se as pessoas abrem este sistema por um domínio que só **encaminha** para o Worker (o sistema então enxerga o próprio endereço como `…workers.dev`), cadastre também `PUBLIC_ORIGIN`, do mesmo jeito, com o endereço que aparece no navegador, como `https://tasks.suaempresa.com` (só o site, sem nada depois). É esse o endereço que o sistema passa a informar ao Chancela, e é ele que deve estar em *Sites deste app*. Um domínio ligado direto no Worker (**Settings → Domains & Routes**) não precisa disso.

Publique o Chancela (na versão que tem tokens de API pessoais) **antes** deste sistema.

## Entrar e sair

- Não há tela de login aqui. Quem abre o sistema sem estar identificado é mandado ao Chancela e volta já dentro.
- **Sair** encerra o acesso a este sistema neste navegador. A sessão no Chancela continua, e é ela que abre este e os outros sistemas: em um computador compartilhado, saia também de lá.
- Para tirar o acesso de alguém, desative a pessoa no Chancela. Para mudar o que ela pode fazer, mude o `role` ou as permissões `tasks.*` dela. Vale na requisição seguinte.

## Modo API

Para usar o sistema sem navegador (um script, um agente), a pessoa cria um **token de API pessoal no Chancela**: no perfil dela (`/me`), em **Tokens de API**, escolhendo "Moljud Control" na lista de apps. A aba **API** do quadro tem o atalho.

- O token começa com `cht_`, aparece uma única vez e vale de 1 a 365 dias (o padrão é 90). Cada pessoa tem até 10 por app.
- Ele é enviado em cada chamada, no cabeçalho `Authorization: Bearer <token>`, e faz o que o dono pode fazer: token de `administrador` faz tudo, e os demais fazem o que as permissões `tasks.*` do dono dão.
- As rotas são as mesmas que a tela usa. As principais: `GET /api/board`, `POST /api/cards`, `PATCH /api/cards/:id`, `POST /api/cards/:id/comments`, `POST /api/cards/:id/archive`, `GET /api/export`, `POST /api/import`.
- Ele para de valer quando vence, quando o dono o revoga no Chancela, quando o dono é desativado, ou quando o administrador desmarca "Permitir tokens de API pessoais" no app.

```bash
curl -H "Authorization: Bearer SEU_TOKEN" https://SEU-APP/api/board
```

## Vindo da versão com usuários próprios

Ao publicar esta versão sobre um banco que já tem dados:

- As tarefas, colunas, comentários e históricos continuam. Onde havia o id de uma pessoa, passa a haver o **e-mail** que ela tinha aqui. Para que as tarefas continuem com o mesmo dono, a pessoa precisa existir no Chancela **com o mesmo e-mail**.
- Contas, senhas, links de convite, sessões, tokens `mjc_`, a página `/setup` e os roots deixam de existir, e os dados deles são apagados. **Não há volta** sem restaurar um backup do banco.
- Quem estava no quadro aparece como "Sem acesso" até o Chancela confirmar a pessoa (ativa, e `administrador` ou com `tasks.complete`).
- O secret `SETUP_ROOT_PASSWORD_SHA256` pode ser removido.

## Decisões e limites

- **Se o Chancela estiver fora do ar, ninguém entra aqui.** O sistema pergunta por ele a cada requisição e não guarda uma resposta antiga.
- A lista de pessoas do quadro é copiada do Chancela no máximo uma vez por minuto. Por isso, alguém desativado pode continuar aparecendo como opção de responsável por até um minuto. Isso não dá acesso a ninguém: o acesso é sempre conferido na hora.
- Quem perde o acesso continua nas tarefas em que já era responsável, marcado como "Sem acesso", mas não pode ser colocado em novas.
- O sistema lê até 2.000 usuários do Chancela.
- A última coluna do quadro conta como "concluído". Uma coluna nova entra antes dela.
- O log de auditoria do antigo `/setup` fica guardado no banco, sem tela. O registro de quem entrou e de quem criou tokens agora é o log de auditoria do Chancela.

## Exportar e importar

No topo da tela, em qualquer aba, **Exportar** baixa um arquivo com todas as tarefas do quadro (inclusive as arquivadas), as colunas e os comentários. Qualquer pessoa que vê o quadro pode exportar.

**Importar** (só administradores), ao lado, lê um arquivo desses e **adiciona** as tarefas como novas: nada do que já existe é alterado ou apagado, então importar o mesmo arquivo duas vezes duplica as tarefas. Cada tarefa vai para a coluna de mesmo nome (ou para a primeira, se ela não existir). Um responsável que não tem acesso ao quadro fica de fora. O histórico automático não é levado; os comentários sim, com o nome de quem escreveu e a marca "(importado)". Limite por arquivo: 1.000 tarefas.

## Onde está cada coisa

`main.ts` registra as rotas. `chancela.ts` é o único arquivo que fala com o Chancela. `auth.ts` descobre quem faz cada requisição (cookie ou token de API). `board.ts` é o quadro e a cópia de quem pode ser responsável. `pages.ts` serve as páginas, e `/` é também a entrada. `public/assets/` tem os scripts e o estilo.
