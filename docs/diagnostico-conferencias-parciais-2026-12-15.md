# Diagnóstico das conferências parciais — 15/12/2026

## Escopo

Coorte de 28 demandas com chamado aberto no GLPI e resultado na versão vigente. Produção consultada em transação somente leitura. Simulação em SQLite isolado, com metadados e extrações salvas; sem leitura paga, alteração de originais ou confirmações em nome de pessoas. A reprodução usa a associação exata entre arquivo, hash e páginas persistidas. Dados e documentos da coorte não integram este relatório nem os testes.

## Correções técnicas

- Aproveitamento de evidências já salvas por página, incluindo textos cujo registro antigo perdeu os campos estruturados. Mantidos os controles de versão, origem, confiança e conflito.
- Releitura com evidência própria examinada antes de rejeitar um trecho antigo truncado.
- Reconhecimento de abreviação R., de loteamento e de Bairro com dois pontos em qualificações explícitas.
- Recorte de regiões retangulares materializado antes de girar 90/270 graus.
- Tentativas de OCR aguardadas dentro do orçamento do worker; tarefas esgotadas não reabrem diariamente sem mudança ou ação explícita.
- Contador de releitura baseado em alvos contratuais atuais; reservas antigas não contam como novos trabalhos.
- Associação não resolvida entre empresas apresentada como dúvida de referência, sem novas rodadas de OCR.

## Medição simulada

Na mesma coorte, 2 de 28 demandas passam a Sem erros; 26 permanecem parciais. Três campos mudam: CNPJ e remuneração ganham confirmação pela evidência independente já salva; endereço passa de não localizado a conferido. Nenhuma referência foi alterada, e nenhum novo erro documental foi criado. Isto é simulação, não aplicação em produção.

As causas remanescentes se sobrepõem por demanda:

| Causa | Demandas |
| --- | ---: |
| Referência ambígua ou identificador inválido no GLPI | 8 |
| Nome comercial informado como razão social | 5 |
| Campo não localizado | 5 |
| Valor sem associação comprovada | 4 |
| Leitura ainda sem evidência suficiente | 3 |
| Somente bloqueio de validação ou de arquivo | 3 |
| Empresa de referência não identificada entre as partes | 2 |
| Valores conflitantes nos documentos | 2 |
| Nomes contidos um no outro, sem equivalência comprovada | 2 |

A presença do valor esperado no texto não foi usada para escolher uma empresa, reparar identificadores ou aprovar campos sem evidência. Os casos remanescentes exigem tratamento da causa indicada, e não sucessivos merges ou sincronizações.

## PDF e releitura da coorte anterior

12 dos 13 arquivos iniciais estavam concluídos na medição. Um PDF conserva 6 de 7 páginas lidas. A página restante registra cinco tentativas inconclusivas e não retornou caracteres nos testes locais em outras orientações; isso não comprova que esteja em branco. O original permanece preservado.

A reserva de releitura da mesma demanda estava antiga: o monitor corrigido encontra zero alvos contratuais direcionados elegíveis e mantém o PDF como uma pendência real. Não declarar fila zerada.

## Validação após merge

Confirmar a assinatura do deploy, a atualização pela nova etiqueta de regras e os resultados oficiais. O teste sintético e a simulação não substituem esta verificação. A homologação dos modelos continua sendo registro do responsável para versão e hash exatos; não foi realizada por esta correção.
