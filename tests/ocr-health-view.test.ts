import {test} from 'node:test';import assert from 'node:assert/strict';
import {createElement} from 'react';import {renderToStaticMarkup} from 'react-dom/server';import {OcrHealthStatus} from '../src/OcrHealthNotice.js';
test('aviso mostra atraso como alerta, pausa como informação e falha de consulta sem anunciar fila saudável',()=>{
 const view=(health:any,error=false)=>renderToStaticMarkup(createElement(OcrHealthStatus,{health,error}));
 assert.match(view({state:'stalled',pending:2,message:'Fila sem avanço'}),/role="alert"/);
 assert.match(view({state:'paused',pending:2,message:'Fila pausada'}),/role="status"/);
 assert.equal(view({state:'idle',pending:0}), '');
 assert.match(view(null,true),/avanço da fila ainda não pôde ser confirmado/);
});
