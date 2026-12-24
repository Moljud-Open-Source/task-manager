# Moljud Control

O quadro de tarefas da Moljud: Quadro, Lista e Painel. As pessoas entram pelo [Chancela](https://github.com/Moljud-Open-Source/Chancela), que também diz o que cada uma pode fazer (`readAll` vê tudo, `writeAll` altera tudo).

O guia completo (permissões, configuração no Chancela, modo API, o que é público, limites) está em **[sandbox/LEIAME.md](sandbox/LEIAME.md)**.

## Variáveis de ambiente

O sistema (Moljud Control) não guarda usuários: eles vêm do **Chancela**, o cadastro de usuários da organização. Para isso ele precisa de **duas** variáveis, as duas do tipo secret:

| Nome | Tipo | Obrigatória | Para que serve |
|---|---|---|---|
| `CHANCELA_URL` | Secret | Sim | O endereço do Chancela, como `https://chancela.suaempresa.com` |
| `CHANCELA_API_KEY` | Secret | Sim | A credencial deste sistema no Chancela. Começa com `chk_` e é mostrada uma única vez, quando um administrador cria o app lá |

Sem elas, ou com um valor fora do formato, o app sobe normalmente, mas ninguém entra: a página inicial mostra o passo a passo da configuração (os nomes do que falta, nunca os valores).

Elas precisam ser cadastradas em cada lugar onde o app roda:

| Onde o app roda | Como cadastrar |
|---|---|
| Cloudflare, publicando pelo Git | No painel: **Workers & Pages** → o Worker → **Settings** → **Variables and Secrets** → **Add** → tipo **Secret** → nome e valor → **Deploy** |
| No seu computador (`npm run dev`) | `npm run secret set CHANCELA_URL` e `npm run secret set CHANCELA_API_KEY` |
| Cloudflare, publicando pelo terminal | Os mesmos comandos também enviam para a Cloudflare quando o terminal está logado. Eles avisam. |
| Servidor Linux | Os mesmos comandos, no próprio servidor |

O comando pede o valor em um prompt oculto. Nunca coloque a credencial em arquivos do repositório, nem em conversas.

O secret `SETUP_ROOT_PASSWORD_SHA256`, de versões anteriores, não é mais usado e pode ser removido.

O que o administrador do Chancela precisa fazer (cadastrar este sistema como app com o poder **Listar usuários** e marcar as permissões `readAll` e `writeAll` de cada pessoa; o schema o próprio sistema envia ao Chancela) está em [sandbox/LEIAME.md](sandbox/LEIAME.md). Banco de dados e demais ligações são criados sozinhos, e `REDOMA_NAME`, que aparece em `wrangler.jsonc`, é gerada automaticamente.

## Comandos

```bash
npm install
```

```bash
npm run dev
```

```bash
npm run test
```

Construído com o [Redoma](https://github.com/Moljud-Open-Source/Redoma), um template TypeScript para Cloudflare Workers e Linux que mantém o app em uma sandbox. O manual dos comandos está em [redoma/README.md](redoma/README.md).

## Atualizações

As atualizações são scripts curtos na pasta `sync/`, um por origem. Cada um é a lista completa do que a atualização escreve; abra para ver e edite para mudar. Rode com tudo commitado:

| Comando | O que faz |
|---|---|
| `node sync/task-manager.ts` | Traz a versão nova do Moljud Control para uma cópia dele: o app, o motor e os documentos. |
| `node sync/redoma.ts` | Traz só o motor Redoma mais novo (`redoma/` e `deps/`). |

Os dois mostram todos os arquivos que mudam, pedem confirmação e rodam `npm run test` no fim. Com `--commit`, commitam o resultado quando os testes passam. De onde cada um baixa está em `sync/sources.ts`. A pasta `sync/` é sua: nenhuma atualização a sobrescreve. Para proteger um arquivo, acrescente o caminho em `never` no script.

### Atualizar pelo GitHub, com uma requisição web

A sua cópia tem um workflow, `.github/workflows/sync.yml`, que roda a mesma atualização no GitHub e commita quando o app passa nos testes, sem ninguém no terminal. Em um fork, abra a aba **Actions** uma vez e habilite os workflows. Depois acione em **Actions** → **Sync** → **Run workflow**, ou de qualquer lugar com uma requisição:

```bash
curl -X POST https://api.github.com/repos/DONO/REPOSITORIO/dispatches \
  -H "Authorization: Bearer TOKEN" -H "Accept: application/vnd.github+json" \
  -d '{"event_type":"sync"}'
```

`TOKEN` é um [token fine-grained](https://github.com/settings/personal-access-tokens/new) com **Contents: Read and write** só no seu repositório. Para receber um pull request para revisar em vez de um commit, envie `{"event_type":"sync","client_payload":{"pull_request":true}}`. Uma atualização que não passa nos testes não envia nada. A requisição roda `sync/task-manager.ts`; `"script":"redoma"` em `client_payload` roda `sync/redoma.ts`. As opções estão em [redoma/README.md](redoma/README.md#updating-on-github).

Uma cópia criada antes deste workflow o recebe rodando `node sync/task-manager.ts` uma vez no computador, depois de acrescentar `".github/workflows/sync.yml"` em `addOnly` nesse script (a atualização mostra a linha).

## Licença

[MIT](LICENSE).
