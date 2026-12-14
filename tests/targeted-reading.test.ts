import {test} from 'node:test';
import assert from 'node:assert/strict';
import {targetedReadingTargets,mergeTargetedReading,targetedCoverageProgress} from '../server/targeted-reading.js';
const reading={version:4,text:'NOME EMPRESARIAL: ESCOLA EXEMPLO LTDA',fields:{razaoSocial:['ESCOLA EXEMPLO LTDA']},problem:'',method:'OCR',needsReview:true,pages:1};
const pending=[{field:'cnpj',status:'missing',sourceDocuments:['Cartão CNPJ.png']},{field:'razaoSocial',status:'matches'}];
test('seleciona somente pendências e páginas conhecidas, sem valores do GLPI no alvo',()=>{
 const targets=targetedReadingTargets('Cartão CNPJ.png',reading,pending);
 assert.equal(targets.length,1);assert.deepEqual(targets[0].fields,['cnpj']);assert.equal(targets[0].page,1);
 assert.deepEqual(targetedReadingTargets('Cartão CNPJ.pdf',{...reading,pages:12},pending),[],'não adivinha página em PDF longo');
 assert.deepEqual(targetedReadingTargets('Cartão CNPJ.png',reading,pending,['cnpj']),[],'protege campos confirmados');
 assert.deepEqual(targetedReadingTargets('Cartão CNPJ.png',reading,[{field:'cnpj',status:'different'}]),[]);
 assert.deepEqual(targetedReadingTargets('Cartão CNPJ.png',reading,[{field:'cnpj',status:'review',partlyMatches:true}]),[]);
});
test('releitura preserva texto e campos bons e só acrescenta o campo pendente com trecho de origem',()=>{
 const target=targetedReadingTargets('Cartão CNPJ.png',reading,pending)[0];
 const next={text:'CNPJ: 11.444.777/0001-61',fields:{cnpj:['11.444.777/0001-61'],razaoSocial:['OUTRA ESCOLA LTDA']},method:'OCR da região',confidence:90};
 const merged=mergeTargetedReading(reading,next,target);
 assert.equal(merged.text,reading.text);assert.deepEqual(merged.fields.razaoSocial,reading.fields.razaoSocial);
 assert.deepEqual(merged.fields.cnpj,['11.444.777/0001-61']);assert.equal(merged.fieldOrigins.cnpj[0].page,1);
 assert.equal(merged.needsReview,true);assert.equal(merged.method,'OCR');
 assert.deepEqual(targetedReadingTargets('Cartão CNPJ.png',merged,pending),[],'não repete a mesma tentativa');
});
test('falha ou conflito não substitui resultados anteriores nem aprova campos',()=>{
 const r={...reading,fields:{...reading.fields,cnpj:['11.444.777/0001-61']}};
 const target=targetedReadingTargets('Cartão CNPJ.png',r,[{field:'cnpj',status:'review'}])[0];
 const failed=mergeTargetedReading(r,{problem:'Sem memória'},target);
 assert.deepEqual(failed.fields,r.fields);assert.equal(failed.targetedAttempts[0].outcome,'failed');
 assert.deepEqual(targetedReadingTargets('Cartão CNPJ.png',failed,[{field:'cnpj',status:'review'}]),[]);
 const conflict=mergeTargetedReading(r,{text:'CNPJ: 00.817.900/0001-26',fields:{cnpj:['00.817.900/0001-26']}},target);
 assert.deepEqual(conflict.fields.cnpj,r.fields.cnpj);
});
test('origem por página permite retentar apenas a página do campo em PDF longo',()=>{
 const r={...reading,pages:20,fieldOrigins:{cnpj:[{page:7,value:'11.444.777/0001-61',excerpt:'CNPJ'}]}};
 const target=targetedReadingTargets('Contrato.pdf',r,[{field:'cnpj',status:'review',source:'Contrato.pdf'}]);
 assert.equal(target[0].page,7);
});

 test('tentativa antiga não impede o worker; indisponibilidade temporária permite retomar o mesmo alvo',()=>{
 const target=targetedReadingTargets('Contrato.png',reading,[{field:'cnpj',status:'missing',source:'Contrato.png'}])[0];
 const old={...reading,targetedAttempts:[{signature:'assinatura-v1',outcome:'failed'}]};
 assert.equal(targetedReadingTargets('Contrato.png',old,[{field:'cnpj',status:'missing',source:'Contrato.png'}]).length,1);
 const deferred=mergeTargetedReading(old,{awaitingOcr:true,transient:true,problem:'Leitor indisponível'},target);
 assert.equal(deferred.targetedAttempts.at(-1).outcome,'deferred');assert.deepEqual(deferred.fields,old.fields);
 assert.equal(targetedReadingTargets('Contrato.png',deferred,[{field:'cnpj',status:'missing',source:'Contrato.png'}]).length,1);
 });

test('conflitos de referência e nome comercial não são enviados de novo ao OCR',()=>{
 for(const code of ['reference_trade_name','reference_name_typo','reference_conflict','name_contained','conflicting_values','invalid_identifier'])assert.deepEqual(targetedReadingTargets('Contrato.png',reading,[{field:'razaoSocial',status:'review',reviewReason:{code}}]),[]);
 assert.equal(targetedReadingTargets('Contrato.png',reading,[{field:'cnpj',status:'review',reviewReason:{code:'uncertain_reading'}}]).length,1);
});
test('timeout na releitura preserva evidência e permite nova tentativa em outro lote',()=>{
 const comparisons=[{field:'cnpj',status:'missing',source:'Contrato.png'}];const target=targetedReadingTargets('Contrato.png',reading,comparisons)[0];
 const next=mergeTargetedReading(reading,{problem:'Tempo limite excedido'},target);assert.deepEqual(next.fields,reading.fields);assert.equal(next.targetedAttempts.at(-1).outcome,'deferred');assert.equal(targetedReadingTargets('Contrato.png',next,comparisons).length,1);
});

test('página-alvo lida avança a cobertura sem aprovar campo ausente e sem contar repetição ou falha',()=>{
 const target=targetedReadingTargets('Contrato.png',reading,[{field:'cnpj',status:'missing',source:'Contrato.png'}])[0];
 const next=mergeTargetedReading(reading,{text:'Documento com texto reconhecido, sem identificador empresarial.',fields:{},method:'OCR'},target);
 assert.equal(targetedCoverageProgress(next),1);assert.equal(next.fields.cnpj,undefined);assert.equal(next.needsReview,reading.needsReview);
 assert.equal(targetedCoverageProgress({...next,targetedAttempts:[...next.targetedAttempts,...next.targetedAttempts]}),1);
 assert.equal(targetedCoverageProgress(mergeTargetedReading(reading,{text:'',fields:{}},target)),0);
 assert.equal(targetedCoverageProgress(mergeTargetedReading(reading,{text:'Texto parcial',problem:'Tempo limite excedido'},target)),0);
 assert.equal(targetedCoverageProgress({...next,targetedAttempts:[{...next.targetedAttempts[0],textHash:null}]}),0);
});
