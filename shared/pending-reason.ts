/** Describes uncertainty without changing the result of the document comparison. */
export function pendingReason(row:any):{code:string;label:string;action:string}|undefined {
 if(row.reviewReason?.code==='invalid_identifier')return {code:'invalid_identifier',label:'Identificador lido com dígitos inválidos',action:'Confira o identificador no documento cadastral. Se o número estiver incorreto no GLPI, esclareça a referência no chamado.'};
 if(row.reviewReason?.code==='reference_conflict')return {code:'reference_conflict',label:'Corrigir referência no GLPI',action:'Confirme a taxa aplicável no chamado e registre a referência correta.'};
 if(row.reviewReason?.code==='party_unresolved')return {code:'party_unresolved',label:'Empresa de referência a esclarecer',action:'Identifique no chamado qual das empresas contratantes corresponde a este campo. Os valores e as fontes foram preservados; outra rodada de OCR não resolve esta dúvida.'};
 if(row.status==='not_applicable'||row.status==='ambiguous')return;
 const reason=row.missingReason;
 const make=(code:string,label:string,action:string)=>({code,label,action});
 const source=row.expectedDocument?` (${row.expectedDocument})`:'';
 if(reason==='awaiting_version')return make(reason,'Versão atual pendente','Sincronize o chamado e atualize a leitura dos anexos da versão atual.');
 if(reason==='coverage_partial')return make(reason,'Cobertura parcial','Confira os anexos e as aprovações diretamente no chamado e o acesso da integração: nem todas as origens puderam ser consultadas.');
 if(reason==='value_unassociated')return make(reason,'Valor encontrado sem associação',`Confira no original se o valor pertence a este campo${source}. A presença no texto não confirma o campo.`);
 if(reason==='download_pending')return make(reason,'Arquivo ainda não importado','Atualize a leitura para obter o anexo que consta no chamado.');
 if(/formato sem leitor/i.test(row.message||''))return make('unsupported','Formato sem leitor','Preserve o original e encaminhe a conferência interna do formato recebido. O leitor automático não suporta este formato; isso não comprova erro no documento.');
 if(reason==='empty_source')return make(reason,'Anexo recebido em branco','Confira o original e as demais páginas ou anexos no chamado. Se o conteúdo estiver realmente em branco, registre essa ausência e encaminhe a pendência ao responsável.');
 if(reason==='not_sent'||row.field==='files')return make('not_sent','Arquivo não enviado',`Anexe ao chamado o documento de origem${source} e sincronize novamente.`);
 if(reason==='download_failed'||/não foi possível (?:baixar|obter).*anexo|anexo ainda não obtido/i.test(row.message||''))return make('download_failed','Falha ao baixar','Confira se o anexo abre no GLPI e tente sincronizar e atualizar a leitura novamente.');
 if(reason==='partial'||row.reviewReason?.code==='partial_source'||/^review:partial:/.test(row.field||''))return make('partial','Página não lida','Atualize a leitura para recuperar as páginas restantes. Se persistir, encaminhe a conferência interna das páginas pendentes no original; não confirme a leitura como completa.');
 if(reason==='read_failed'||reason==='unreadable'||/^file:/.test(row.field||''))return make('read_failed','Falha na leitura','Abra o original e atualize a leitura. Se persistir, encaminhe a recuperação ou conferência interna do arquivo recebido, preservando a pendência.');
 if(reason==='source_unidentified')return make(reason,'Origem não identificada',`Identifique qual anexo contém o campo${source}. Não é possível afirmar que o arquivo não foi enviado.`);
 if(reason==='not_printed')return make(reason,'Dado não informado','Solicite um documento que contenha o dado ou esclareça a informação no chamado.');
 if(reason==='not_located'||row.status==='missing')return make('not_located','Campo não localizado',`Confira o campo no original${source} e faça uma releitura do trecho onde ele aparece.`);
 if(row.status==='review'||/^review:/.test(row.field||''))return make('confirmation','Valor aguardando confirmação','Compare o valor e o trecho de origem com o original. Confirme a leitura somente se estiverem corretos.');
}
