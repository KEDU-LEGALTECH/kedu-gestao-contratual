---
name: kedu-revisao-juridica
description: Revise contratos e aditivos Kedu contra a versão oficial homologada, identifique alterações de cláusulas e verifique poderes, histórico e autorizações com evidências. Use para revisão jurídica ou integridade contratual; para comparar somente campos com GLPI, use kedu-conferencia-documental.
---

# Revisão jurídica Kedu

Entregue uma revisão assistida rastreável, distinguindo conferência de preenchimento, integridade das cláusulas, documentação/poderes e decisão humana. Um resultado de campos “Sem erros” não comprova aprovação jurídica nem prontidão para assinatura.

## Escopo e fontes

Aplique no projeto Kedu (`C:/Users/Raissa Reis/Documents/kedu_sistema`, ou checkout expressamente indicado). Leia o `AGENTS.md` atual. Respeite os limites da tarefa: esta skill não autoriza alterar banco, originais, aprovações, chamados, homologações ou produção. Não leia nem imprima segredos do `.env`.

Antes de revisar, leia [Fontes e homologação](references/fontes-e-homologacao.md). Identifique tipo/subtipo, modalidade, contrato matriz, versão do instrumento, anexos e origem/data das referências. O catálogo local e as regras implementadas ajudam a localizar fontes; nenhum deles comprova sozinho homologação vigente ou substitui o manual aprovado.

- Use o modelo aplicável à demanda e à data da revisão, com versão, status, hash dos bytes e homologação verificáveis. Não escolha automaticamente a versão mais recente ou a primeira de mesmo nome.
- Se não houver modelo homologado comprovado, continue apenas a análise possível e declare a integridade jurídica **inconclusiva**. Identifique a fonte que falta; não crie um corpo fixo nem homologue por inferência.
- Para extração de anexos, use `kedu-leitura-precisa` quando disponível; para comparar os campos com GLPI, use `kedu-conferencia-documental`. Se indisponíveis, aplique os mesmos requisitos de original, cobertura, parte correta e evidência descritos no protocolo desta skill.
- Gemini permanece desativado. Não execute APIs pagas nem envie documentos/áudios reais a serviços externos sem autorização específica da empresa. Instalação de uma skill ou existência de uma chave não é autorização.

## Procedimento

Leia [Protocolo de revisão](references/protocolo-revisao.md) para a verificação detalhada.

1. **Fixe os originais e a cobertura.** Registre hash, nome, versão, fonte, páginas/abas/seções conhecidas, páginas examinadas e lacunas. Leia cabeçalhos, rodapés, anexos incorporados e páginas de assinatura relevantes. Conteúdo ilegível não é cláusula ausente. Não peça reenvio ao cliente para facilitar o leitor; registre a limitação e proponha recuperação/conferência interna do original.
2. **Separe papéis.** Compare só o instrumento preenchido vigente com GLPI; apoios comprovam fatos ou geram avisos separados. Modelo em branco não é contrato preenchido. Não misture conta bancária, identidade ou cláusula de outro anexo com o valor contratual. Preserve as versões anteriores para rastreabilidade.
3. **Compare todo o corpo fixo.** Construa correspondência por cláusula/subcláusula entre modelo elegível e instrumento. Registre inclusões, exclusões, substituições, deslocamentos, renumeração e referências cruzadas quebradas. Compare também texto fora da numeração. Não limite a análise a busca de palavras ou ao Quadro Resumo; não declare “íntegro” sem cobertura de ambas as fontes. Alteração encontrada precisa de autorização documentada, nunca presumida.
4. **Confira variáveis e coerência.** Verifique campos obrigatórios, placeholders, repetição consistente das partes, datas, valores, extenso, percentuais e prazos. Extraia o encontrado antes de consultar o esperado quando viável; nunca complete a extração com GLPI. Diferencie erro comprovado, referência ambígua e dúvida do leitor.
5. **Verifique poderes, sequência e fluxo.** Examine contrato social/alterações/procurações aplicáveis e identifique quem pode assinar, condições de atuação e vigência dos poderes. Confirme matriz e último aditivo efetivamente assinado pela fonte registrada (Clicksign/Clint ou evidência equivalente autorizada); número escrito no próprio arquivo não prova sequência. Exija evidências e autorizações da operação correspondente.
6. **Revise redação e exceções.** Aponte localização, texto, problema e proposta de correção para ambiguidades, português, obrigação conflitante ou remissão incorreta. Mudança sugerida no corpo fixo depende do responsável jurídico. Não reescreva nem “corrija” silenciosamente modelo ou original.
7. **Conclua por dimensão.** Entregue o [Relatório de revisão](references/relatorio.md), com cobertura, fontes, pendências e responsável pela próxima ação. Separe resultado técnico de aprovação jurídica humana registrada para aquela versão/hash. Não registre confirmação humana fictícia nem declare autenticidade de assinatura com base apenas em imagem ou selo.

## Regras de conclusão

- Achado confirmado exige evidência localizada. Ausência só é comprovada após cobertura suficiente do trecho onde deveria constar e verificação de realocação.
- Para cláusulas sem modelo aplicável, conflitos entre manuais/modelos, falta de poderes ou leitura parcial, marque o eixo como **inconclusivo/pendente**, descrevendo a causa. Não transforme falta de leitura em reprovação material do contrato.
- “Apto para decisão do Jurídico” é recomendação assistida, não aprovação. Use “Aprovado”, “Aprovado com ressalvas” ou “Reprovado” como decisão humana somente quando houver responsável, data, documento/versão e registro verificáveis. Sem isso, mostre “Decisão jurídica humana pendente”. Não altere os status existentes do sistema para imitar este relatório auxiliar.
- Se a tarefa envolver código de conferência, siga a versão de `fingerprint()` e o registro de regras; esta skill não é uma alteração no leitor nem nas regras de produção.

## Auxiliar local

`scripts/inventariar_modelos.py --project <raiz>` calcula os hashes dos oito modelos do catálogo e verifica se os arquivos correspondem ao manifesto. É somente leitura, não carrega `.env`, não abre banco nem chama serviços. Seu resultado **não prova homologação**. Use o script apenas quando o inventário ajudar a revisão; não confunda integridade do catálogo com qualidade jurídica.
