import {test} from 'node:test';import assert from 'node:assert/strict';
import {waitForDeferredRetry} from '../server/reading-cycle-wait.js';
test('continuação espera a tentativa dentro do mesmo orçamento com heartbeat e sem laço ocupado',async()=>{
 let at=1000,beats=0;const waits:number[]=[];
 const opts={now:()=>at,paused:async()=>false,heartbeat:async()=>{beats++;},sleep:async(ms:number)=>{waits.push(ms);at+=ms;}};
 assert.equal(await waitForDeferredRetry(61000,121000,opts),true);assert.deepEqual(waits,[30000,30000]);assert.equal(beats,2);
 assert.equal(await waitForDeferredRetry(null,121000,opts),false);assert.equal(await waitForDeferredRetry(121000,121000,opts),false);
 assert.equal(await waitForDeferredRetry(at,121000,opts),false);assert.equal(waits.length,2);
});
test('pausa interrompe a espera sem consumir tentativa ou ultrapassar o prazo',async()=>{
 let at=0,paused=false;const waits:number[]=[];
 assert.equal(await waitForDeferredRetry(90000,120000,{now:()=>at,paused:async()=>paused,heartbeat:async()=>{paused=true;},sleep:async(ms)=>{waits.push(ms);at+=ms;}}),false);
 assert.deepEqual(waits,[30000]);assert.equal(at,30000);
});
