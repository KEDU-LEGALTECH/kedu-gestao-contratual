# Limpeza de manutenção — 14/12/2026

Foram removidos nove arquivos sem chamadas nos imports, testes, scripts npm,
workflows, comandos locais ou documentação operacional do repositório:

- server/blank-image.ts: heurística antiga de compressão PNG, sem consumidor.
  O leitor atual verifica os pixels da renderização integral de páginas PDF.
- server/reading-recovery-summary.ts: comparação pontual de dois SQLite locais.
- server/reconcile-processing-status.ts: ajuste pontual de status no SQLite antigo.
- server/recover-pending-native-text.ts e server/recover-pending-pages.ts:
  recuperações manuais anteriores à fila persistente e ao cache de páginas.
- server/reuse-current-attachment-readings.ts: reaproveitamento pontual de bytes
  do SQLite; o fluxo atual usa comprovação de hash e o Storage privado.
- server/run-docling-batch.ts, server/retry-docling-batch.ts e
  server/refresh-docling-batch.ts: executores do piloto histórico no SQLite,
  substituídos pelo leitor complementar integrado e pelos testes atuais.

O código removido continua recuperável pelo histórico Git. Não executar esses
scripts antigos no banco de produção: a produção utiliza Supabase/PostgreSQL,
com objetos no Storage e esquema kedu_migration.

Continuam preservados o leitor Docling e seu instalador, PaddleOCR, os testes,
as migrações, os modelos, as skills documentais, as ferramentas de backup e
restauração e os exemplos de implantação. src/vite-env.d.ts é uma declaração
ambiente do compilador e não pode ser tratada como arquivo sem uso por não ter
imports. Ferramentas CLI independentes também não são removidas só por isso.

A recuperação atual utiliza npm run worker no ambiente protegido já existente.
npm run reading:benchmark, npm run db:backup e npm run db:verify-backup
continuam disponíveis. Medições de produção devem conectar diretamente ao
Supabase; o .env local aponta para o SQLite histórico.

A limpeza de branches só remove referências cujo commit está incorporado em
migracao-supabase. main, a branch de produção, branches com trabalho exclusivo
e branches locais associadas a worktrees são preservadas. O inventário de nomes
e commits removidos foi salvo localmente em data/branch-cleanup-2026-12-14.json.
Uma referência pode ser recuperada com git branch NOME SHA usando esse inventário;
os commits continuam alcançáveis pelo histórico da branch de produção.
Nenhuma pasta de documentos, backup, modelos OCR ou dependência compartilhada
entre worktrees foi apagada. Não houve mudança de plano ou de outro projeto.

As entradas de deploymentEnabled das branches remotas removidas também foram
retiradas. A branch desta limpeza continua sem deploy de Preview.
