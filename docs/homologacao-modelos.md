# Registro de aprovação dos modelos

A conferência dos campos do contrato com o GLPI não depende da aprovação de
um modelo para gerar uma minuta nova. A geração e a assinatura continuam
bloqueadas quando falta a homologação exigida para a versão escolhida.

Se o modelo já foi aprovado pelo responsável jurídico:

1. Abra **Modelos** e localize o tipo, subtipo, modalidade e versão corretos.
2. Confira a fonte e o **SHA-256** exibido. A aprovação precisa abranger esse
   arquivo; aprovação de outro arquivo, mesmo com o mesmo nome, não se transfere.
3. Use **Preparar prévia para homologação** e **Baixar prévia — não assinar**.
   A prévia mostra os campos pendentes e não usa dados de clientes. Ela pode ser
   preparada sem criar demanda real, escola, contrato ou aprovação.
4. Confira o modelo editável e a prévia no Word, incluindo cláusulas, campos,
   ordem, tabelas e layout. Se a aprovação anterior não abranger a adaptação,
   obtenha a aprovação da versão exata antes de registrá-la.
5. Em **Registrar aprovação**, informe uma referência verificável: ata, parecer,
   chamado ou registro que identifique a decisão, o responsável e a data.
   Confirme a declaração apenas se ela for verdadeira e registre a homologação.

O portal vincula o registro à pessoa autenticada, à versão, ao hash dos bytes
e à referência informada. A homologação permanece imutável. Se o arquivo mudar,
será necessária nova versão e aprovação correspondente. Preparar ou baixar uma
prévia não aprova o modelo, não aprova uma demanda e não libera assinatura.

Perfis sem permissão jurídica não podem gerar esta prévia nem homologar.
Uma referência não pode ser preenchida com uma aprovação presumida. A confirmação
da pessoa responsável não é substituída pela análise automática.

## Operação e armazenamento

A migração `024.sql` cria, somente no esquema configurado do Kedu, uma prévia
de revisão por versão. Cliques repetidos reutilizam a mesma prévia e não acumulam
documentos. O hash da prévia é verificado no download e antes da homologação.
Os originais não são modificados. Não são usados serviços pagos, novas credenciais
ou rotinas de outros projetos.
