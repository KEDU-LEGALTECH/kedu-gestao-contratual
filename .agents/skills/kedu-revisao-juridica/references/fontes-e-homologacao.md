# Fontes e homologação

Todos os caminhos de código abaixo são relativos à raiz do projeto, não ao diretório de instalação da skill. Confira a revisão atual; este mapa descreve a estrutura encontrada em 01/12/2026.

## Hierarquia e disponibilidade

1. Decisão/homologação humana identificada para os bytes e a versão exatos do modelo ou da exceção.
2. Manual aprovado aplicável, com título, responsável, versão/data e seção; modelo oficial aplicável e seus anexos.
3. GLPI: solicitação, decisões e retificações públicas, com origem e ordem temporal; trata dados da demanda, não modifica por si só o corpo fixo.
4. Regras implementadas e documentação do projeto como apoio para localizar e explicar o comportamento atual, sem promovê-las a parecer ou manual aprovado.

A instrução recebida cita `references/manual_contratos.md` e `references/modelos_aditivo.md`. Esses dois arquivos originais não foram localizados no checkout durante a criação. Não há cópias inventadas nesta skill. Antes de certificar fidelidade ao manual, localize a versão aprovada ou registre a pendência. Não conclua que o manual não existe na empresa só porque falta no checkout.

## Mapa de referências existentes

| Fonte | Uso | Limite |
|---|---|---|
| `templates/official/catalog.json` e DOCX no mesmo diretório | Candidatos, modalidade, slots, fonte e hashes | Cadastro local não é prova de aprovação |
| `server/official-templates.ts` | Critérios de status, hash, compatibilidade e homologação | Ler arquivo é seguro; importar seu módulo pode inicializar/migrar banco |
| `server/structured-docx.ts` e `server/documents.ts` | Campos autorizados e comparação do corpo fixo em DOCX compatível | Não certificam automaticamente PDF/imagem ou qualquer Word recebido |
| `shared/responsibility.ts` | Matriz implementada, fontes citadas e `documentConflicts` | Notas de ambiguidade precisam de decisão humana |
| `server/governance.ts` | Eixos, evidências e exigências por operação | Regra implementada não comprova verificação real dos documentos |
| `shared/official-fields.ts` e `shared/request-policy.ts` | Campos e consistência por tipo | Não substituir extração por valor esperado |
| `server/workflow.ts`, `server/postgres-addendum.ts` | Histórico e sequência | Registro local depende da prova da fonte consultada |
| `server/integrations.ts` | Situação de Clicksign/Clint | Integração de assinatura não está ativa na versão inspecionada |

O catálogo encontrado contém três contratos de garantia (Completa, Conjunta e Prevista) e cinco aditivos (conta bancária, vigência, repasse, cashback e taxa). Não adaptar um deles para fornecedor, marketing, educacional ou outra operação sem fonte e autorização aplicáveis.

## Como comprovar modelo elegível

Registre `version_id`, tipo/subtipo, modalidade, versão, status, bytes/hash real, fonte, responsável, referência/data da homologação e inativação. O arquivo a comparar deve ter o mesmo hash da versão homologada; descarte prévias com dados de demonstração como fonte aprovada. Confirme elegibilidade também para a operação, não só pelo nome.

Em produção, a fonte é Supabase/PostgreSQL, esquema `kedu_migration`. SQLite local antigo e pacotes de revisão de outubro não comprovam situação atual. Não execute `server/db.ts`, `registerOfficialCatalog`, `legal:package` ou scripts que inicializam/migram banco para diagnosticar homologações.

Quando uma consulta de diagnóstico estiver autorizada e houver conexão segura disponível, use acesso direto de leitura; nunca exponha credenciais. A consulta abaixo não deve ser executada automaticamente por esta skill:

```sql
BEGIN TRANSACTION READ ONLY;
SET LOCAL search_path TO kedu_migration, pg_catalog;
SELECT v.id AS version_id, t.name, v.version, v.status,
       c.document_type, c.subtype, s.modality, c.demonstration,
       s.source_url, s.template_hash AS catalog_hash,
       encode(sha256(v.bytes), 'hex') AS actual_hash,
       h.template_hash AS approved_hash, h.user_id AS reviewer_id,
       h.reference AS approval_reference, h.created AS approved_at,
       i.version_id IS NOT NULL AS inactive
FROM template_versions v
JOIN templates t ON t.id = v.template_id
JOIN template_catalog c ON c.version_id = v.id
JOIN template_sources s ON s.version_id = v.id
LEFT JOIN template_homologations h ON h.version_id = v.id
LEFT JOIN inactive_template_versions i ON i.version_id = v.id
ORDER BY t.name, v.version DESC;
ROLLBACK;
```

Para elegibilidade, exija status `aprovado`, não demonstrativo, não inativado, homologação identificada, `actual_hash = approved_hash` e correspondência do arquivo usado com `actual_hash`; investigue também divergência do hash cadastrado. Não escolha a última linha por padrão. Se a situação não puder ser verificada, registre “homologação não verificada” e prossiga apenas com conclusões sustentadas pelas fontes disponíveis.

## Conflitos conhecidos a conferir

Leia `documentConflicts` em `shared/responsibility.ts`: títulos/ordinal, representação por procurador, PIX e conta de terceiro, testemunhas, cashback, regras de repasse, datas de vigência e numeração de cláusula. Não normalizar nem corrigir essas diferenças como se fossem erros de OCR; obtenha a decisão vigente e registre sua fonte. Omissão no modelo e exigência no manual são conflito de fontes até resolução documentada.
