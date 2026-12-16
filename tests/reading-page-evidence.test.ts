import {test} from 'node:test';import assert from 'node:assert/strict';
import {cachedPageEvidence,withCachedPageEvidence} from '../server/reading-page-evidence.js';
import {verifiedFieldEvidence} from '../server/verified-field-evidence.js';
import {savedPageEvidenceFixture,qualifiedAddressFixture,abbreviatedAddressFixture,rotatedReadingImage} from './reading-fixtures.js';
import {extractQualifiedParties} from '../server/qualification-reading.js';
import {readProcessingFile} from '../server/file-reading.js';
const row=(reading:any,page=2)=>({page,reading:JSON.stringify(reading)});

test('evidência da página salva resolve o campo sem alterar valores, texto ou aprovação do documento',()=>{
 const page=savedPageEvidenceFixture(),rows=[row(page)];
 const previous={text:'Contrato preservado',fields:{remuneracao:['11,84%']},pages:4,method:'PDF com OCR',needsReview:true,fieldOrigins:{remuneracao:[{value:'11,84%',page:2,excerpt:'11,84%'}]}};
 const original=structuredClone(previous),enriched=withCachedPageEvidence(previous,cachedPageEvidence(rows,4,4));
 assert.equal(verifiedFieldEvidence(previous,'remuneracao','11,84%','document'),false);
 assert.equal(verifiedFieldEvidence(enriched,'remuneracao','11,84%','document'),true);
 assert.equal(verifiedFieldEvidence(enriched,'remuneracao','12,84%','document'),false);
 assert.equal(verifiedFieldEvidence(enriched,'remuneracao','11,84%','bank'),false);
 assert.equal(enriched.needsReview,true);assert.deepEqual(enriched.fields,previous.fields);assert.equal(enriched.text,previous.text);assert.deepEqual(previous,original);
});

test('versão errada, tentativa falha, página fora da cobertura e observações conflitantes não confirmam',()=>{
 const p=savedPageEvidenceFixture();
 assert.deepEqual(cachedPageEvidence([row({...p,version:3}),row({...p,incomplete:true}),row({...p,pageAttempt:{attempts:2}}),row(p,5)],4,4),[]);
 const pages=cachedPageEvidence([row(p),row(savedPageEvidenceFixture('12,84%'))],4,4);
 assert.ok(pages.every(p=>!p.fields.includes('remuneracao')));
 const r=withCachedPageEvidence({text:'Contrato',fields:{remuneracao:['11,84%']},pages:4,method:'PDF com OCR'},pages);
 assert.equal(verifiedFieldEvidence(r,'remuneracao','11,84%','document'),false);
});

test('texto preservado em cache antigo recupera o campo sem usar referência externa',()=>{
 const p={...savedPageEvidenceFixture(),fields:{}};
 const pages=cachedPageEvidence([row(p)],4,4);
 assert.deepEqual(pages[0].values.remuneracao,['11,84%']);
 const r=withCachedPageEvidence({text:'Contrato',fields:{remuneracao:['11,84%']},pages:4,method:'PDF com OCR'},pages);
 assert.equal(r.fieldOrigins.remuneracao[0].page,2);
 assert.equal(verifiedFieldEvidence(r,'remuneracao','11,84%','document'),true);
 assert.equal(verifiedFieldEvidence({...r,incomplete:true},'remuneracao','11,84%','document'),false);
});

test('releitura com página diferente da origem conhecida permanece inconclusiva',()=>{
 const p=savedPageEvidenceFixture();
 const r={text:'Contrato',fields:{remuneracao:['11,84%']},pages:4,method:'PDF com OCR',fieldOrigins:{remuneracao:[{value:'11,84%',page:1,excerpt:'11,84%'}]},targetedReadings:cachedPageEvidence([row(p)],4,4)};
 assert.equal(verifiedFieldEvidence(r,'remuneracao','11,84%','document'),false);
});

test('qualificação aceita loteamento e Bairro com dois pontos, sem endereço residencial',()=>{
 const p=extractQualifiedParties(qualifiedAddressFixture())[0];
 assert.deepEqual(p.fields.rua,['Loteamento Exemplo']);assert.deepEqual(p.fields.bairro,['Centro']);
 assert.deepEqual(p.fields.endereco,['Loteamento Exemplo, 10, Centro']);
});

test('região de imagem retangular gira 90 e 270 graus depois do recorte sem perder o original',async()=>{
 for(const rotation of [90,270] as const){
  const bytes=await rotatedReadingImage(rotation),original=Buffer.from(bytes);
  const r=await readProcessingFile(bytes,'contrato.png',{page:1,x:0,y:0,width:1,height:1,rotation:rotation===90?270:90});
  assert.equal(r.problem,'');assert.ok(r.fields.cnpj?.includes('11.444.777/0001-61'));assert.deepEqual(bytes,original);
 }
});

test('associação entre várias empresas é pendência de referência, sem repetir OCR',async()=>{
 const {comparisonReviewReason}=await import('../server/comparison-review-reason.js');
 const {pendingReason}=await import('../shared/pending-reason.js');
 const {targetedReadingTargets}=await import('../server/targeted-reading.js');
 const reason=comparisonReviewReason({partyUnresolved:true,guided:false,qualifiedName:false,conflictingValues:false,readings:[],field:'conta'});
 assert.equal(reason.code,'party_unresolved');
 assert.equal(pendingReason({status:'review',reviewReason:reason})?.code,'party_unresolved');
 const fixture={...savedPageEvidenceFixture(),pages:1};
 assert.deepEqual(targetedReadingTargets('Contrato.pdf',fixture,[{field:'remuneracao',status:'review',reviewReason:reason}]),[]);
});

test('abreviação R. na sede não perde o logradouro nem adota o endereço da outra parte',()=>{
 const p=extractQualifiedParties(abbreviatedAddressFixture())[0];
 assert.deepEqual(p.fields.rua,['R. Exemplo']);assert.deepEqual(p.fields.endereco,['R. Exemplo, 10, Centro']);
});
