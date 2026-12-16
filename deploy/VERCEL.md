# Publicação na Vercel

O portal roda na Vercel, com a funcao `api/index.ts` na regiao `yul1` e as telas estaticas em `dist/`. O OCR roda separadamente no workflow protegido do GitHub Actions; nao depende de manter este computador ligado.

A configuracao usa funcoes com limite de 300 segundos e nenhum Vercel Cron. O plano e os limites de faturamento pertencem a conta de hospedagem e podem ser compartilhados com outros projetos; este guia nao solicita mudanca de plano ou desses limites.

O trabalho em segundo plano não fica rodando: o **agendador do próprio Supabase** (`pg_cron`, incluído no plano) chama duas rotas, que fazem a parte vencida e terminam. Crie o agendamento com `deploy/supabase-cron.sql` depois do primeiro deploy, com o domínio de produção.

| Rota | Agenda | O que faz |
|---|---|---|
| `/api/cron/glpi-sync` | a cada 15 min | sincroniza o GLPI quando um horário de `GLPI_SYNC_TIMES` passou sem sincronização concluída. Cada execução consulta até 100 chamados e respeita o limite de leitura de 230 s. A lista restante fica no banco e a chamada seguinte continua desse ponto, sem refazer a descoberta do ciclo. Falhas de um chamado não impedem os seguintes. |
| `/api/cron/reading` | a cada 15 min | retoma leituras paradas há mais de 20 min, enfileira o que falta ler e lê documentos por até `READING_CYCLE_SECONDS` (padrão 180 s na Vercel) |

As rotas só respondem com `Authorization: Bearer <CRON_SECRET>`. A fila fica no banco com trava: execuções sobrepostas não leem o mesmo documento.

### Continuação e diagnóstico da sincronização GLPI

A sincronização manual e a automática usam a mesma reserva em `settings` (`glpiSyncLease:v1`). O status da tela consulta essa reserva, compartilhada entre as instâncias. Ela expira após pelo menos 15 minutos se uma função for encerrada sem liberar; uma execução antiga não pode liberar a reserva de outra.

O ciclo fica em `glpiSyncCycle:v1`, com IDs pendentes, contadores e falhas. A continuação só avança na mesma transação que salva os chamados: uma falha de gravação reverte ambas. Os grupos autorizados são verificados novamente na continuação. Mudanças no escopo da integração iniciam um novo ciclo. Ao terminar a lista, o ciclo seguinte volta a descobrir chamados novos e a tentar os que falharam; cobertura incompleta e cópias anteriores continuam preservadas.

O histórico distingue chamados ainda não consultados, chamados com falha e consulta de documentos incompleta. Inclui amostras da etapa e do motivo (HTTP 401/403, DNS, conexão, timeout ou limite da execução), sem tokens, corpos de resposta ou texto dos documentos. `Parcial` exige verificar esses motivos; não comprova falha do OCR. Não é necessária nova variável de ambiente nem migração para este controle: são usadas entradas na tabela `settings` já existente.

## Leitura de documentos: digitais na Vercel, OCR só com PaddleOCR

Uma identificação inicial (`triageOnly`) com texto de capa, sem identificação explícita
de documento de apoio, continua na fila para leitura integral. Texto legível na primeira
página não comprova ausência de contrato nas demais. O original em cache é reaproveitado;
a leitura completa decide se o anexo é instrumento contratual ou documento de apoio.
Documentos de apoio reconhecidos e arquivos já lidos por completo não são repetidos por
essa regra. A etiqueta de conferência foi atualizada para recalcular as demandas abertas.

Tarefas destinadas ao OCR mantêm a identificação `ocr-worker:` na fila compartilhada,
inclusive após nova tentativa ou retomada de execução interrompida. A API da Vercel não
as consome nem as marca como concluídas por não conseguir fazer OCR. Quando há trabalho
digital novo na mesma demanda, a verificação da fila pode devolver explicitamente a tarefa
à API. Essa identificação usa `reading_jobs.last_error`, sem migração ou novo segredo.

### Anexos do GLPI com acesso restrito ao módulo Documentos

Um perfil pode consultar chamados e baixar seus arquivos, mas receber `403 ERROR_RIGHT_MISSING`
nas rotas genéricas `Document_Item` e `Document/{id}`. Nessa situação, a integração consulta
`Ticket/{id}?with_documents=true`, que fornece o inventário e os metadados no contexto do
chamado. O download continua usando `Document/{id}?alt=media`, após revalidar o grupo e o
vínculo atual. Não é necessário cadastrar outro token nem conceder acesso de edição.

A lista alternativa não identifica necessariamente a mensagem de origem. Esses arquivos
aparecem em **Anexos sem mensagem identificada**; não são atribuídos a uma aprovação por
horário ou nome. Arquivos sem vínculo público individual só são incorporados quando todas
as origens da conversa puderam ser enumeradas e não há registros privados. Caso contrário,
a cobertura continua parcial, preservando as cópias anteriores como tal. Uma resposta sem
`_documents`, malformada ou de outro chamado nunca é considerada um inventário vazio válido.

As funções da Vercel não têm Python, então não têm PaddleOCR nem Docling. Só com Tesseract o comparativo perdeu campos em imagens (JPEG 69% iguais e 10 campos perdidos, contra 97% com PaddleOCR), por isso a Vercel **não faz OCR**:

- **Lidos na Vercel, com o mesmo resultado do leitor completo:** PDF com texto em todas as páginas, Word, ODT, XLSX e PPTX sem imagens a ler (logotipos e ícones pequenos são ignorados, como no leitor completo). No histórico, cerca de 47% dos anexos.
- **Aguardando OCR:** imagens, PDFs com alguma página escaneada e documentos com imagem incorporada. Ficam com "Aguardando leitura com OCR", não são tentados de novo na Vercel e nunca substituem uma leitura anterior que funcionou. Onde o PaddleOCR estiver configurado (leitor completo), eles voltam à fila normalmente.
- **Leitura de região** responde que precisa do PaddleOCR; uma correção enviada como imagem ou digitalização é recusada com orientação para enviar PDF com texto ou Word.

Para ativar a leitura dos digitais no esquema usado pela Vercel: `UPDATE settings SET value='false' WHERE key='documentReadingPaused'`. Não use `OCR_ENGINE=legacy` em produção.

**Gemini desativado.** Não há autorização para chamadas à API do Google: mantenha `DOCUMENT_VISION_ENABLED=false` e `GEMINI_PAID_DATA_APPROVED=false`, e não cadastre `GEMINI_API_KEY` na Vercel.

A imagem do `Dockerfile` prepara o PaddleOCR durante a construção e valida os modelos com uma imagem sintética. Os modelos ficam em `/app/ocr`, fora do volume de dados. Compare a leitura local e a do contêiner com o mesmo snapshot e os mesmos arquivos de referência. Use `--scanned` para selecionar PDFs cujo histórico registra OCR ou páginas pendentes e `--report <arquivo>` para guardar os resultados de cada execução. Confira o motor e as páginas realmente lidas no relatório antes de interpretar a comparação.

## Variáveis de ambiente

Configure no projeto da Vercel. Nunca em variáveis `VITE_*`.

| Variável | Valor |
|---|---|
| `KEDU_ROLE` | `api` |
| `KEDU_DATABASE` | `postgres` |
| `KEDU_PG_SCHEMA` | `kedu_migration` (cópia de homologação atual) |
| `SUPABASE_URL`, `SUPABASE_DATABASE_URL` | conexão do Session pooler |
| `SUPABASE_CA_CERT` | conteúdo PEM do certificado (`\n` escapado é aceito) |
| `SUPABASE_SECRET_KEY`, `SUPABASE_STORAGE_BUCKET` | Storage privado dos anexos |
| `CRON_SECRET` | valor aleatório longo; o mesmo vai no cofre do Supabase (`deploy/supabase-cron.sql`) |
| `GLPI_*`, `GLPI_SYNC_TIMES` | como no `.env` atual (ex.: `07:00,12:00,16:00`) |
| `DOCUMENT_VISION_ENABLED` | `false` |
| `GEMINI_PAID_DATA_APPROVED` | `false` (não cadastre `GEMINI_API_KEY`) |
| `TRUST_PROXY_HOPS` | `1` (a Vercel fica na frente da função) |
| `ALLOWED_ORIGINS` | endereço do portal na Vercel |
| `KEDU_PG_POOL` | opcional; padrão `3` conexões por instância na Vercel (o Session pooler tem limite de clientes somado entre as instâncias) |

Use Node.js 24 no projeto (o portal usa `node:sqlite`).

## Arquivos grandes

Funções da Vercel recebem e respondem até 4,5 MB por requisição.

- **Envios** (documento assinado, correção, matriz, modelos): arquivos acima de 4 MB vão do navegador direto ao Storage privado por link de envio (`POST /api/uploads`), numa pasta do usuário; a rota de sempre recebe o arquivo de lá com o mesmo limite de tamanho e o apaga. Outro usuário não consegue usar o envio, e ele não pode ser reutilizado.
- **Anexos lidos** acima de 4 MB saem por link temporário e privado do Storage (5 minutos), gerado só depois da verificação de acesso: download com o nome original e PDF/imagem abertos no navegador. `scripts/storage-upload.ts <pasta> --refresh-large` regrava os anexos grandes já enviados com o tipo correto.
- **Demais arquivos** respondidos pela API acima de 4 MB (download direto do GLPI, documento assinado, conferências, matriz) são enviados em partes (streaming), que não têm esse limite. Só na Vercel; localmente nada muda.

Na Vercel só a pasta temporária aceita escrita: o cache e a trava de leitura ficam nela automaticamente.

O OCR de páginas concluídas de PDF é salvo no PostgreSQL para a leitura continuar em outra instância. Para um esquema PostgreSQL já importado, aplique `migrations/020.sql` e `migrations/021.sql` (acesso de usuários; sem ela o login falha) no esquema privado configurado em `KEDU_PG_SCHEMA` antes de iniciar a nova versão. A migração também entra nos novos snapshots preparados depois que o SQLite local é atualizado.

## Antes de publicar

1. Gerar snapshot (`npm run migration:prepare`), enviar anexos (`scripts/storage-upload.ts`) e importar (`scripts/postgres-rehearsal.ts <pasta> --stage-supabase`); renomear o esquema `kedu_migration` para o valor de `KEDU_PG_SCHEMA`.
2. Todos precisam entrar de novo: as sessões não são migradas.
3. Depois do primeiro deploy de produção: criar o agendamento com `deploy/supabase-cron.sql` e conferir em `cron.job_run_details` e `net._http_response`.

## Outras formas de rodar

- `npm start` sem `KEDU_ROLE`: um processo faz tudo (como no computador atual).
- `npm run worker` (`KEDU_ROLE=worker`): só o trabalho em segundo plano, com PaddleOCR. É ele que lê os arquivos "Aguardando leitura com OCR" (no GitHub Actions, uns 40 minutos depois de cada sincronização; autorizado pela empresa).

## Backup

O banco é copiado todo dia pelo GitHub Actions, criptografado, e guardado por 14 dias. Ativação e restauração em [`deploy/BACKUP.md`](BACKUP.md).

## Espaço do Storage

O plano gratuito do Supabase tem 1 GB de Storage. Em 18/11/2026 os anexos ocupavam 367 MB (687 arquivos únicos): 216 MB de chamados abertos na versão atual, 163 MB de anexos que só pertencem a versões antigas dos chamados e 4 MB de chamados fechados. Os 163 MB de versões antigas são os candidatos a limpeza quando o espaço apertar; antes de apagar, confira se nenhuma conferência humana ou leitura reaproveitada (`previouslyVerifiedAttachment`) depende do arquivo, porque o original continua no GLPI mas a conferência registrada aponta para aquela cópia.

## Ainda pendente

- Documentos gerados e assinados continuam guardados no banco (`documents`, hoje sem nenhum); se crescerem, podem ir para o Storage como os anexos.
- Nada disso foi publicado ainda: o primeiro deploy deve ser conferido numa URL de pré-visualização da Vercel antes da troca.

### Leitor PaddleOCR no GitHub Actions

O workflow `.github/workflows/paddleocr-check.yml` roda sozinho de hora em hora, das 07h40 às 19h40 de Brasília (o GitHub pode atrasar ou descartar alguns horários) e também pode ser disparado à mão. Agendado ou com `run_worker`, ele confere a fila antes e termina em cerca de 1 minuto quando nenhum arquivo aguarda OCR. A execução manual sem `run_worker` verifica PNG, JPEG e PDF escaneado com os arquivos sintéticos de `tests/reading-fixtures.ts`, sem acessar o Supabase. O job roda no Ubuntu com Node 24 e Python 3.11.

O processamento de anexos reais em runners do GitHub depende de autorização LGPD da empresa. Após essa autorização, configure o ambiente protegido `kedu-ocr`, com revisão obrigatória, e restrinja suas branches. Defina `KEDU_PG_SCHEMA`, `SUPABASE_URL` e `SUPABASE_STORAGE_BUCKET` como variáveis desse ambiente e `SUPABASE_DATABASE_URL`, `SUPABASE_CA_CERT` e `SUPABASE_SECRET_KEY` como segredos. Só então defina a variável do repositório `KEDU_OCR_WORKER_ENABLED=true` e selecione `run_worker` na execução manual.

O worker usa `npm run worker` e `KEDU_ROLE=worker` para arquivos da versão atual já armazenados e marcados como aguardando OCR, incluindo leituras parciais antigas (`incomplete: true`) que ficaram sem `awaitingOcr`. A pré-verificação usa o mesmo critério e exclui chamados solucionados/fechados e demandas concluídas, canceladas ou em assinatura. Texto, campos e páginas já obtidos são preservados quando a API apenas adia o OCR. Faz um ciclo com orçamento de 10 minutos, com Gemini desativado e sem agendar o GLPI. A fila compartilhada preserva os resultados anteriores e recupera jobs interrompidos pelo limite de tempo após 20 minutos. O workflow precisa estar na branch padrão do GitHub para aceitar o disparo manual.


## Conferência e verificação da entrega

A conferência automática compara os dados do contrato preenchido com a solicitação GLPI.
O resultado de preenchimento não substitui a revisão integral de cláusulas, poderes de
assinatura e aprovações. Comprovantes bancários permanecem como avisos separados.
Em falhas de leitura, preserve o original e encaminhe sua recuperação ou conferência
interna. O envio de nova versão na tela de correção é para alterações do conteúdo.

A recuperação automática de aprovações recusadas pode reaproveitar o chamado sem mudança
por até 24 horas após a tentativa. A sincronização manual verifica novamente as aprovações
parciais imediatamente; mudanças no chamado também provocam nova consulta.

`npm run production:check` seleciona a fonte por `KEDU_DATABASE`. Em PostgreSQL, abre uma
transação somente leitura no esquema indicado por `KEDU_PG_SCHEMA`, sem importar o módulo
que aplica migrações. Confere contas, versões ativas, homologação/hash e configuração,
sem imprimir conexões ou credenciais. Em SQLite, declara que a consulta é local e não
representa a produção. O comando não homologa modelos, não aprova contratos e não
certifica a restauração do backup nem a disponibilidade dos objetos no Storage.
Execute-o somente no ambiente autorizado com as variáveis apropriadas; não use a cópia
SQLite para inferir a situação do Supabase.

Antes de liberar à equipe, confirme com um responsável: login individual; sincronização
e cobertura do GLPI; abertura dos originais; divergência real de taxa; leitura parcial
sem aprovação; aviso bancário sem alteração da comparação do contrato; relatórios e
exportações; responsável e referência de homologação dos modelos utilizados. Testes
fictícios validam o software, mas não substituem a conferência dos documentos reais.


### Recuperação de OCR e documentos corrigidos

A fila e a pré-verificação consideram a cópia corrigida mais recente de cada anexo na versão atual do chamado. O original e as cópias anteriores permanecem preservados. Um envio corrigido que dependa de OCR é aceito e enfileirado automaticamente; a tela acompanha a leitura e atualiza a conferência. Valores do formulário que não foram alterados não são gravados como correção manual.

Uma tarefa esgotada na API pode ser entregue uma vez ao leitor OCR sem gastar suas tentativas nessa hospedagem. Falhas já processadas pelo OCR continuam respeitando tentativas limitadas e intervalo de recuperação; não se apagam pendências nem se aprovam campos sem evidência.

O GitHub oferece duas oportunidades por hora (07h13 a 19h43 de Brasília), com exclusão mútua. Seus agendamentos podem atrasar ou não executar: o histórico e as pendências devem ser verificados na validação da implantação. O merge não comprova o esvaziamento da fila. Gemini continua desativado.

O resumo do workflow informa a quantidade pendente antes e depois da rodada; sucesso da execução não equivale a fila zerada.


### Releitura direcionada e monitor do OCR

O worker também recebe contratos integralmente lidos com campos ainda inconclusivos,
quando existe uma página de origem conhecida. A reserva `ocr-worker:targeted-fields`
impede que a API sem PaddleOCR consuma essas tentativas. A releitura não recebe os
valores esperados do GLPI: acrescenta somente evidência do original para os campos
pendentes. Conflitos, referências ambíguas e confirmações humanas são preservados.
As assinaturas de tentativa usam a versão 2; falhas antigas sem leitor não impedem
a nova passagem. Falhas temporárias ficam adiadas, sem esgotar tentativas do arquivo.

O preflight inclui arquivos parciais e demandas reservadas à releitura direcionada.
No portal, o monitor de leitura aparece para perfis com acesso aos arquivos e aos
dados bancários, limitado às demandas autorizadas. Registra execução, término e
avanço real (páginas, campos/evidências ou conclusão de leitura) em `settings`, chave
`ocrMonitor:v1`, sem guardar conteúdo ou credenciais nesse registro. Uma execução
iniciada ou um heartbeat não contam como avanço.

O aviso de estagnação surge após 120 minutos **de operação** sem avanço, considerando
07h13–19h43 de Brasília todos os dias. A noite não conta nesse prazo. Fila pausada,
fila vazia e espera fora do horário possuem mensagens distintas. Uma falha registrada
pelo worker também gera aviso durante o período de operação. A atualização do monitor
ocorre a cada minuto com a página visível. Se a consulta falhar, a tela informa que não
foi possível confirmar o avanço, sem apresentar um estado saudável.

Ao receber o aviso, o administrador deve conferir a última execução do workflow,
a habilitação `KEDU_OCR_WORKER_ENABLED`, eventuais aprovações do ambiente protegido e
as causas registradas na fila. Não apagar pendências, confirmar campos sem evidência
ou pedir reenvio de documentos para contornar a leitura. O aviso fica no portal;
não envia e-mail ou mensagens externas e não exige novos segredos ou migração.
Após o merge, confirmar o deploy e acompanhar uma execução do worker para validar
os registros de avanço em produção. Os testes locais não comprovam a redução da fila real.


### Acionamento de reserva do OCR

O cron já existente `/api/cron/reading` também pode solicitar o workflow protegido
`paddleocr-check.yml` quando há fila. Ativar na Vercel somente após a autorização
LGPD do ambiente `kedu-ocr`: `KEDU_OCR_DISPATCH_ENABLED=true` e o segredo
`KEDU_GITHUB_ACTIONS_TOKEN`. Use token de acesso refinado restrito ao repositório
KEDU-LEGALTECH/kedu-gestao-contratual com Actions: leitura e escrita, expiração e
responsável definidos. Não usar token pessoal amplo nem expor o valor no navegador.
O token não dá acesso ao GLPI; só aciona o workflow já autorizado. Este consulta
as credenciais existentes no ambiente protegido. O botão de sincronização GLPI
não substitui esse leitor.

O acionamento verifica execuções ativas, pausa administrativa, janela de operação
e intervalo mínimo de 20 minutos, com reserva compartilhada no banco. A concorrência
do workflow permanece habilitada. Sem segredo/ativação, o agendamento anterior continua;
o portal não informa que o acionamento de reserva está ativo. O diagnóstico em
`ocrDispatch:v1` guarda somente estado, horário e identificador da execução.

### Limites de envios

URLs temporárias exigem a permissão da rota de destino e reserva de tamanho:
Até 200 MiB de capacidade reservada por usuário/hora, compartilhada entre instâncias. Como a URL do Storage não vincula o tamanho declarado, cada emissão reserva 20 MiB de capacidade (até 10 URLs por hora), mesmo para um arquivo menor. A reserva
expira em 30 minutos e é consumida uma única vez. O servidor interrompe downloads
acima do tamanho declarado ou do limite da rota, inclusive sem Content-Length.
O limite do bucket privado `kedu-documentos` foi verificado e ajustado para **20 MiB** em 11/12/2026; em uma recuperação ou novo ambiente, configurar o mesmo limite no Supabase Storage;
a URL de upload do Storage não vincula, por si só, o tamanho declarado. Este limite
precisa ser aplicado no bucket para impedir armazenamento temporário excessivo.
Não tornar o bucket público e não excluir originais para reduzir a fila.


### Recuperação completa

`backup-banco.yml` passa a publicar um `.tar.gpg` contendo `database.dump`,
`manifest.json` e os objetos por SHA-256. O dump e as contagens do manifesto usam
um mesmo snapshot PostgreSQL. Cópias temporárias `uploads/` não são originais e
não entram. Cada objeto é verificado por tamanho e hash; referências do banco não
podem apontar para um objeto ausente. O runner restaura o dump em um PostgreSQL 17
local descartável e confere tabelas, referências e arquivos antes da criptografia.
O banco de produção nunca é o destino de restauração. A retenção do artefato é de
14 dias como artefato criptografado no repositório público; a empresa deve manter a senha separada e cópia
criptografada segundo sua política de retenção.

Para recuperar, baixar o artefato criptografado autorizado, descriptografar em ambiente
controlado com GPG e extrair em diretório vazio. Restaurar `database.dump` em um
banco isolado usando `pg_restore --exit-on-error --no-owner --no-privileges`,
validar as contagens do manifesto e enviar `objects/<hash>` ao bucket **privado**
no caminho `manifest.objects[].path`, verificando SHA-256 e tamanho antes de cada
envio. Somente após validação e autorização de troca do ambiente, configurar o
portal para o projeto recuperado. Não apontar o teste para a produção, não executar
`clean` no banco real e não tornar documentos públicos. O código preparado não
comprova que o novo backup de produção já executou: conferir a primeira execução
após o merge e baixar/testar o artefato com o responsável pela recuperação.


### Medir a leitura no banco de produção sem escrever nele

`npm run reading:benchmark -- --production --limit 20` consulta diretamente o
Supabase em transação somente leitura e lê os originais do Storage; não importa o
runtime de banco nem aplica migrações. Configure explicitamente `KEDU_PG_SCHEMA`,
`SUPABASE_URL`, `SUPABASE_DATABASE_URL`, certificado e chave privada do Storage no
ambiente local autorizado. O `.env` antigo com SQLite não mede produção. O comando
não liga Gemini nem serviços pagos e nunca usa os valores esperados do GLPI como
gabarito. A amostra só inclui campos com evidência e autoria em `reading_gold_fields`;
referências conflitantes são excluídas e contadas. Relatório local ignorado pelo Git,
sem nomes, valores contratuais nem senhas. Sem gabarito, precisão é `null`, não 100%.

A primeira calibração por formato e por campo depende de conferência atribuída a
pessoas autorizadas, feita sobre o original. Não registrar automaticamente como
humana uma conclusão do leitor. A validação amostral calibra a automação; não implica
pedir conferência manual de todo documento a cada processamento. Homologação jurídica
continua por versão/hash, sem ser substituída por coincidência de dados com o GLPI.


### Validação das correções operacionais de dezembro

A reserva de OCR tem prioridade sobre arquivos digitais da mesma demanda. A API
não pode remover essa reserva nem consumir as tentativas do worker por causa de
outro anexo ainda em identificação. Trabalhos esgotados pela API são encaminhados
uma vez ao leitor disponível, mantendo limites e preservação das observações.
Uma lista explícita de páginas pendentes prevalece sobre uma flag legada de leitura
completa; não se apagam essas páginas para reduzir a fila. A efetividade da mudança
na fila real deve ser conferida após o deploy da branch migracao-supabase.

O painel de saúde só informa backup comprovado depois de o workflow restaurar o
banco, conferir anexos e publicar o artefato criptografado. Ausência de registro
é apresentada como pendência, não como saúde confirmada.


### OCR sem acionamento adicional na Vercel

O caminho preferido para avançar a fila é o próprio `paddleocr-check.yml`, no
runner padrão `ubuntu-24.04` do repositório **público** KEDU-LEGALTECH/kedu-gestao-contratual.
O GitHub não cobra computação desse runner em repositório público. O workflow de
OCR não publica artefatos nem cria caches de npm/pip. Os documentos continuam no
bucket privado; visibilidade pública do código não autoriza publicar documentos,
segredos, extratos de leitura ou logs com dados contratuais.

Ao executar manualmente, selecionar `migracao-supabase`, `run_worker=true` e até
`remaining_batches=3`. Um lote usa o orçamento existente de dez minutos de leitura;
se terminar com pendências e avanço confirmado pelo monitor, poderá solicitar o
próximo lote com contador decrescente. São no máximo quatro lotes por disparo
(inicial + três continuações), cada job limitado a 25 minutos incluindo preparação.
O agendamento também começa com três continuações. O worker continua serializado
pela mesma trava de concorrência e pela fila durável. Outro lote já em execução ou
aguardando, pausa administrativa, ausência de avanço, fila vazia ou fim da janela
07h13–19h43 de Brasília impedem a continuação. O próximo agendamento ou disparo
manual pode tentar novamente; a fila nunca é apagada para simular avanço.

A continuação usa o `GITHUB_TOKEN` temporário do próprio job, com `actions: write`
e `contents: read`, somente neste repositório. Não criar token pessoal nem cadastrar
credencial na Vercel para esse caminho. O checkout não mantém a credencial Git.
Antes de solicitar outra execução, confirma que o repositório ainda é público;
se ficar privado, a continuação é bloqueada. Leituras reais automáticas e manuais
neste workflow também ficam restritas à branch de produção e ao repositório público.
O teste de fixtures continua disponível sem usar dados de produção.

Manter `KEDU_OCR_DISPATCH_ENABLED` ausente ou `false` na Vercel. A reserva pela
Vercel permanece desligada. Não mudar plano, orçamento ou limite compartilhado da
Vercel, GitHub ou Supabase. Em 11/12/2026 foram verificados o orçamento Actions de
US$ 0 para excedentes e o Spend Cap do Supabase já ativados; não foram modificados.
O OCR acessa diretamente o Supabase e consome a franquia de consultas/transferência
já contratada. O Spend Cap protege os itens cobertos, mas não elimina assinatura,
computação ou adicionais existentes. Se a franquia acabar, preservar a fila e
aguardar a renovação; não desligar o teto nem contratar capacidade automaticamente.
O funcionamento do restante da equipe não é controlado por este workflow.

Referências de cobrança: https://docs.github.com/en/actions/concepts/billing-and-usage
 e https://supabase.com/docs/guides/platform/cost-control.

A branch de revisão `codex/finalizacao-relatorios-operacao` tem deploy automático
desabilitado em `vercel.json`, evitando outro build de preview para estes ajustes.
Essa exceção só vale para essa branch do Kedu; `migracao-supabase` continua com
publicação automática após o merge autorizado.


### Retomada de OCR após atraso do GitHub e recuperação de páginas

A publicação de mudanças no workflow/leitor em `migracao-supabase` inicia uma
sequência limitada no GitHub, quando `KEDU_OCR_WORKER_ENABLED=true`. O agendamento
preferencial continua igual. Se o GitHub executar um agendamento atrasado durante
a noite, a sequência pode terminar fora da janela preferencial, sem descartar o
contador restante nem renová-lo. Continuam no máximo quatro lotes por disparo,
somente com progresso, sem paralelismo, com pausa administrativa, validação de
repositório público e do runner padrão gratuito. O GitHub não garante pontualidade
do cron; a publicação dá um ponto inicial adicional, sem criar agendador na Vercel.

Páginas de PDF que falham deixam metadados de tentativa no cache de páginas,
separados da leitura concluída. Rodadas seguintes priorizam páginas ainda não
tentadas, em vez de gastar todo o orçamento sempre na mesma página. Uma falha não
cancela o OCR complementar das demais páginas. Uma nova tentativa usa resolução
limitada menor para reduzir o tempo de renderização, mantendo os mesmos critérios
de evidência e confiança. Páginas explícitas como pendentes impedem que o arquivo
seja armazenado ou reutilizado como leitura completa.

Resultados bons de página são preservados para o mesmo SHA-256 original e versão
do leitor, mesmo se o fingerprint do código mudar por ajustes de agendamento.
Metadados de falha nunca substituem essas páginas boas e não são prova de leitura.
Não se excluem originais, pendências ou confirmações para reduzir contadores.

Releituras de campos não recebem conflitos de referência (`reference_*`), nome
comercial contido ou divergências estruturais como tarefa de OCR. Essas questões
continuam visíveis na conferência, sem aprovação automática ou cópia do GLPI.
Timeouts permitem retomada, preservando a extração anterior. O worker concilia
reservas de releitura que já não tenham trabalho elegível, sem marcar os campos
como conferidos. O fingerprint de processamento e a versão dos alvos foram
atualizados para que a regra nova alcance demandas abertas.

A branch `codex/ocr-retomada-paginas` também tem preview automático desabilitado
para evitar builds da Vercel nesta revisão. Nenhum plano, limite compartilhado,
instância, API paga ou configuração de outro projeto é alterado. A eficácia no
saldo real da fila deve ser medida após merge e execução; os testes sintéticos
não comprovam leitura completa dos documentos reais nem aprovação jurídica.


### Recuperação final de páginas e reservas de releitura

Páginas sem texto só completam a cobertura sem OCR quando a renderização integral é
uniformemente branca (todos os pixels brancos). Resultado vazio do OCR, baixa confiança
ou pouco contraste não comprovam página em branco. O registro por página preserva o
método e não cria campos ou aprovação.

Páginas com tentativa anterior podem usar até 100 segundos, sempre limitados pelo prazo
já existente do arquivo e do lote. O histórico de falha da mesma versão do leitor
atravessa mudanças no agendamento; páginas concluídas continuam reutilizáveis.
Reservas esgotadas de releitura só são encerradas pelo scanner quando não há mais alvos
nem arquivos pendentes. Isso não resolve ambiguidades do GLPI nem aprova conferências.

A dependência de tipos do Node acompanha a função em produção. Além da instalação,
o tsconfig fixa typeRoots em ./node_modules/@types: com TypeScript 7, a Vercel compila
a função usando um tsconfig temporário fora do projeto e a busca padrão pode gerar
TS2688 mesmo com @types/node instalado. O teste tests/vercel-typescript.test.ts
reproduz essa compilação sem iniciar o servidor ou acessar o banco. A checagem estrita
do build principal continua ativa. Não muda a versão do Node ou o plano Vercel.
Nenhum serviço pago ou acionamento de reserva na Vercel é habilitado por esta alteração.

Progresso confirmado permite retomar a tarefa dentro do mesmo lote de dez minutos,
sem a espera de dez minutos entre páginas. Sem avanço, continuam valendo o backoff
e o limite de tentativas; não há aumento na duração máxima ou no número de lotes.


Na revisão v63, uma página branca exige mínimo e máximo de pixels iguais a 255.
O desvio padrão calculado pode ter resíduo de ponto flutuante mesmo em imagem branca;
não é usado como comparação exata. O OCR worker registra a revisão de recuperação por
demanda/versão do chamado em settings. A mudança de leitor permite uma nova rodada
limitada para falhas antigas elegíveis, com histórico de tentativas preservado. A mesma
revisão não reabre falhas a cada varredura e não toma uma tarefa em execução. Isso não
resolve referências ambíguas nem altera confirmações humanas.

Uma página-alvo concluída com texto reconhecido registra hash e quantidade de caracteres
para permitir continuar os próximos alvos dentro do lote, mesmo sem ganhar um campo.
Isso mede trabalho de leitura, não aprovação ou acerto. Tentativa vazia, parcial, com falha
ou repetida não conta como avanço. As comparações pendentes permanecem preservadas.


### Identificação inicial e histórico da recuperação (v64)

Identificação inicial (triageOnly) não é leitura integral, mesmo quando a primeira
página contém texto. O contador e o preflight do OCR incluem essas fontes quando
o escopo ainda exige leitura. Apoio já identificado, versões substituídas e
chamados encerrados continuam fora da recuperação automática. A API entrega
essas tarefas ao worker existente, que lê o arquivo integralmente e preserva
o original. Não repetir a identificação nem encerrar a tarefa só por haver texto.

Uma falha antiga só é encerrada após verificar ausência de arquivos e alvos
pendentes. Motivo, estado e tentativas anteriores ficam no histórico de settings;
o diagnóstico resolvido recebe resolvedAt, sem apagar sua mensagem original.
No encaminhamento de uma tentativa antiga da API ao OCR, o histórico também
é preservado. Trabalho em execução e falhas digitais ainda pendentes não são
encerrados pelo scanner exclusivo de OCR. Nenhuma confirmação humana é criada.

A versão da conferência foi alterada para recalcular resultados pelos ciclos
existentes. Contas com pontos de agrupamento mantêm todos os dígitos e não são
mais descartadas como artefato. Qualificações com cadastrada no CNPJ ou pessoa
jurídica seguida de CNPJ são extraídas independentemente da referência GLPI.

Na validação local da coorte, uma das 27 conferências parciais passou a Sem erros
e dois campos bancários ganharam comparação válida. As demais pendências não
foram aprovadas artificialmente. A consulta somente leitura com o novo contador
em 14/12/2026 encontrou 12 arquivos em 10 demandas ainda exigindo leitura;
o zero anterior não abrangia a identificação inicial. Esses números são uma
medição, não garantia de fila estática ou de leitura concluída após o merge.

O ajuste reutiliza o workflow público e seus limites, sem aumentar frequência,
duração ou continuação dos lotes e sem ativar serviços pagos. Após o merge,
acompanhar o próximo lote existente e conferir contagens e motivos finais.

### Recuperação de Unicode nas leituras

O PostgreSQL rejeita `\u0000` e substitutos UTF-16 isolados ao converter texto
JSON para `jsonb` (erro `22P05`). O leitor substitui somente esses caracteres
nos metadados derivados por `�`, sem juntar palavras ou dígitos. Acentos, emoji,
escapes literais, páginas pendentes e flags de cobertura são preservados.
Um campo que contenha o marcador permanece inconclusivo: a normalização não
remove o caractere para fabricar um identificador válido. A etiqueta v65
recalcula as conferências pelos ciclos já existentes.

Antes da consulta da fila no preflight e na abertura da conexão do portal,
`recoverReadingUnicode` recupera extrações, páginas em cache e resultados
afetados, dentro de uma transação e do esquema configurado. Cada JSON anterior
fica arquivado em base64 com hashes antes/depois em
`settings/readingUnicodeRecovery:v1:<hash>`. Esse arquivo de auditoria contém
dados documentais: deve permanecer privado no banco, sem exportação para logs.
O procedimento é idempotente, não transfere confirmações humanas para outro
hash e invalida a conferência derivada dos arquivos recuperados para recálculo.
Se um lote antigo ainda gravar um valor inválido, a próxima inicialização volta
a recuperá-lo; o registro de auditoria não impede a nova verificação.

Nenhum original, objeto do Storage, hash do documento, chamado, status, aprovação
ou contador de tentativas é alterado. Não há nova frequência, tempo de execução,
serviço pago ou credencial. Após o merge, conferir o próximo lote automático e
a contagem real de pendências; este ajuste não significa que a fila já zerou.

### Conferências parciais e prévia de homologação

A versão `v66-field-provenance-and-model-review` recalcula as demandas abertas.
Ela reconhece AG/CC em blocos bancários e cidade/estado por extenso na qualificação;
não usa a referência GLPI para preencher o valor extraído. Uma qualificação que
identifica apenas Kedu não apaga os campos rotulados da outra parte.

Releituras de percentuais podem aproveitar o consenso documentado de dois leitores,
inclusive em regiões com média baixa, mantendo rótulo, página e trechos. Um passe
isolado ou coincidência com o GLPI não basta. A recuperação tenta primeiro os
caracteres digitais da página, sem OCR. Falta de origem em leitura antiga permite
revisitar progressivamente as páginas conhecidas, com o mesmo limite de duas
páginas por demanda e ciclo. Referências ambíguas ou inválidas continuam pendentes.
Uma nova versão de recuperação permite uma retomada das tentativas antigas,
preservando o histórico e os limites normais de execução e repetição.

O registro de aprovação dos modelos está documentado em
[`docs/homologacao-modelos.md`](../docs/homologacao-modelos.md). A migração `024.sql`
cria apenas a tabela de prévias de revisão do Kedu; não homologa modelos. A pessoa
responsável deve informar a referência real e confirmar a versão/hash no portal.

Na cópia consistente de produção capturada em 15/12/2026, a simulação inicial
abrangeu 32 conferências parciais (a fila estava mudando durante as leituras).
Sem OCR adicional, duas passaram a Sem erros e duas a Aguardando correção porque
divergências documentais ganharam evidência. Os demais casos não foram aprovados
artificialmente. Esse é resultado de simulação, não redução aplicada em produção.

### Fundos de imagem sem caracteres

A regra `v67-background-image-evidence` inspeciona os pixels da imagem original
antes do OCR. Somente imagens de um quadro, com cores de baixo contraste e pixels
idênticos ao longo de todo um eixo e até oito faixas sem repetição de cor,
recebem a classificação de fundo sem conteúdo
textual. A inspeção registra dimensões e SHA-256. Letras claras, barras repetidas
mesmo com baixo contraste, múltiplos quadros e arquivos inválidos permanecem no leitor.

O anexo continua disponível. Se tiver sido enviado como contrato, continua em
**Contrato não lido**, com causa **sem conteúdo**; não vira contrato conferido.
Fundos genéricos são apoio e não consomem tentativas repetidas de OCR. Uma nova
versão de recuperação permite uma retomada limitada de falhas antigas, mantendo
o histórico e os limites existentes. Não há serviço pago, novo agendamento ou
alteração em outros projetos.

O controle de tentativas também conta páginas úteis já persistidas para o mesmo
original e versão do leitor, sem duplicar fingerprints. Isso evita consumir uma
tentativa sem avanço quando o arquivo ainda preserva a extração anterior, mas o
cache já recebeu páginas novas. Tentativas falhas e páginas de outros originais
não contam como progresso. Esse controle não confirma campos nem libera assinatura.

Uma leitura parcial ou aguardando OCR de arquivo genérico também retoma a leitura
integral, em vez de voltar à identificação inicial da capa. As páginas já salvas
permanecem disponíveis e um contrato encontrado nas páginas seguintes volta ao
fluxo normal de conferência.


### Recuperação limitada e evidências de páginas

A conferência aproveita o texto e a localização de páginas já persistidas para o mesmo SHA-256 e a mesma versão de leitor. Falhas, páginas incompletas e observações conflitantes não confirmam campos. Os valores do GLPI não são entradas da recuperação.

O worker mantém o limite existente de dez minutos por ciclo. Durante esse orçamento, aguarda retentativas elegíveis em intervalos curtos, com heartbeat, sem criar novos agendamentos. O limite de três tentativas sem progresso permanece. Uma tarefa de OCR esgotada não é reaberta diariamente: precisa de nova versão de documento/chamado, substituição explícita ou revisão do leitor, com histórico preservado.

O monitor conta releitura direcionada apenas quando ainda existe um alvo elegível em contrato vigente. Uma reserva antiga não equivale a uma releitura pendente. Arquivos parciais continuam contabilizados mesmo sem alvos direcionados. Quando todas as demandas pendentes esgotaram tentativas, o alerta informa recuperação interna em vez de prometer outra rodada.

Não se deve sincronizar repetidamente nem reenviar documentos para contornar página sem texto reconhecido. Preservar o original e a pendência; fila vazia não equivale a homologação jurídica ou ausência de divergências.

A verificação inicial separa pendências visíveis de trabalhos executáveis (saída runnable). Quando só restam tarefas esgotadas pela mesma revisão, o workflow termina antes de instalar PaddleOCR; o contador de pendências permanece e o alerta exige recuperação interna. Uma revisão nova permite a retomada limitada já prevista.
