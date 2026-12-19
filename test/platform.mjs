// Platform tests with mocks. No network, no key, no account.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'platform-'));
const { backtest, checkSoftExits, loadPaper, readSymbols, runCheck } = await import('../src/platform.mjs');
const { closedDailyBars } = await import('../src/research.mjs');
const { signalFor } = await import('../src/strategy.mjs');
const { answerChat, buildPacket, deterministicChat, dueSession, explain, modelStatus, _resetCalls } = await import('../src/model.mjs');
let n=0,f=0; const check=(name,ok,extra='')=>{n++; if(!ok){f++; console.log('FAIL',name,extra);}};
const bars=(closes)=>closes.map((c,i)=>({t:1700000000+i*86400,date:new Date((1700000000+i*86400)*1000).toISOString().slice(0,10),open:c,high:c*1.01,low:c*0.99,close:c,volume:1}));
const flat=Array(40).fill(100);
check('flat market, no signal', signalFor(bars(flat))?.direction===null);
check('short history, null', signalFor(bars(flat.slice(0,10)))===null);
// down then sharp up produces a crossover somewhere; find it causally
const v=[...Array(30)].map((_,i)=>120-i).concat([...Array(20)].map((_,i)=>91+i*2));
let sigAt=-1; for(let i=28;i<v.length;i++){ if(signalFor(bars(v.slice(0,i+1)))?.direction==='long'){sigAt=i;break;} }
check('crossover fires causally', sigAt>30, String(sigAt));
const B=bars(v.slice(0,sigAt+1));
let out=runCheck({symbols:['TEST'],barsBySymbol:{TEST:B},quotes:{TEST:v[sigAt]}});
check('paper entry opened', out.opened.length===1, JSON.stringify(out).slice(0,200));
check('fence respected, 25% of 1000', out.opened[0].quantity*out.opened[0].entryPrice<=250.01);
check('soft exits recorded', out.opened[0].stopPrice<out.opened[0].entryPrice && out.opened[0].targetPrice>out.opened[0].entryPrice);
out=runCheck({symbols:['TEST'],barsBySymbol:{TEST:B},quotes:{TEST:v[sigAt]}});
check('duplicate signal refused', out.opened.length===0);
let p=loadPaper(); const pos=p.positions[0];
const exits=checkSoftExits(p,{TEST:pos.stopPrice-5});
check('gap through stop exits at price seen', exits.length===1 && exits[0].exitReason==='stop' && exits[0].exitPrice<pos.stopPrice);
check('kill switch blocks entries', runCheck({symbols:['NEW'],barsBySymbol:{NEW:B},quotes:{NEW:100},killed:true}).opened.length===0);
const bt=backtest(bars([...v,...Array(60)].map((x,i,a)=>i<v.length?x:130+Math.sin(i)*8)),{testingCount:7});
check('backtest runs, costs and halves present', bt.all.trades>=1 && 'secondHalf' in bt && bt.testingCount===7, JSON.stringify(bt.all));
check('backtest warns placeholder', /Placeholder/.test(bt.warning));
// packet redaction: poison everything
const packet=buildPacket({session:{name:'euro'},reads:[{symbol:'TEST',signal:'long',reason:'x',values:{close:100,date:'2026-12-18',balance:9999,account:'123'},cash:5,positions:[{symbol:'TEST'}],token:'secret'}],headlines:['h']});
const s=JSON.stringify(packet);
check('packet has no account/cash/token/positions/balance', !/123|secret|cash|positions|account|balance|9999/.test(s), s);
// note: balance is a numeric whitelisted-shaped value key; verify below
_resetCalls();
check('no key, deterministic works', (await explain(packet,{env:{}})).provider==='none');
let captured=null;
const okFetch=async(url,opts)=>{captured={url,opts}; return {ok:true,status:200,json:async()=>({candidates:[{content:{parts:[{text:JSON.stringify({explanation:'Plain read.',theory:null})}]}}]})};};
const g=await explain(packet,{fetchFn:okFetch,env:{GEMINI_API_KEY:'test-key'}});
check('gemini mock parses', g.provider==='gemini' && g.explanation==='Plain read.');
check('analysis runs hydrogen', captured.url.includes('gemini-4-hydrogen:generateContent') && g.lane==='analysis');
_resetCalls(); const c=await explain(packet,{fetchFn:okFetch,env:{GEMINI_API_KEY:'test-key'},lane:'chat'});
check('chat runs flash-lite', captured.url.includes('gemini-3.5-flash-lite:generateContent') && c.lane==='chat');
check('key in header, never URL', !captured.url.includes('test-key') && captured.opts.headers['x-goog-api-key']==='test-key');
_resetCalls();
const bad=async()=>({ok:false,status:429,json:async()=>({})});
check('429 falls back deterministic', (await explain(packet,{fetchFn:bad,env:{GEMINI_API_KEY:'k'}})).provider==='none');
_resetCalls();
const junk=async()=>({ok:true,status:200,json:async()=>({candidates:[{content:{parts:[{text:'not json'}]}}]})});
check('malformed falls back', (await explain(packet,{fetchFn:junk,env:{GEMINI_API_KEY:'k'}})).provider==='none');
_resetCalls();
const failover=async(url)=>url.includes('generativelanguage')
  ? {ok:false,status:429,json:async()=>({})}
  : {ok:true,status:200,json:async()=>({result:{response:JSON.stringify({explanation:'Backup read.',theory:null})}})};
const b=await explain(packet,{fetchFn:failover,env:{GEMINI_API_KEY:'k',CLOUDFLARE_ACCOUNT_ID:'a',CLOUDFLARE_API_TOKEN:'t'}});
check('gemini miss tries cloudflare backup', b.provider==='cloudflare' && /backup after Gemini/.test(b.note||''), JSON.stringify(b));
_resetCalls();
check('both down falls back deterministic', (await explain(packet,{fetchFn:bad,env:{GEMINI_API_KEY:'k',CLOUDFLARE_ACCOUNT_ID:'a',CLOUDFLARE_API_TOKEN:'t'}})).provider==='none');
// sessions: 2026-12-18 is Friday; 17:05Z = 12:05 ET
check('us midday due', dueSession(new Date('2026-12-18T17:05:00Z'),{})?.name==='us-midday');
check('attempted session not due again', dueSession(new Date('2026-12-18T17:05:00Z'),{'us-midday:2026-12-18':true})===null);
check('friday night asia skipped', dueSession(new Date('2026-12-19T02:05:00Z'),{})===null);
// summer DST: 16:05Z = 12:05 EDT
check('DST keeps ET wall time', dueSession(new Date('2026-07-15T16:05:00Z'),{})?.name==='us-midday');

// An in-progress US session never fires a signal. 17:00Z is noon ET in
// December; 22:00Z is after the 4:15pm ET cutoff.
const dated=[{date:'2026-12-17',close:1},{date:'2026-12-18',close:2}];
check('closed bars exclude in-progress session', closedDailyBars(dated,new Date('2026-12-18T17:00:00Z')).length===1);
check('closed bars include today after cutoff', closedDailyBars(dated,new Date('2026-12-18T22:00:00Z')).length===2);
check('failed symbol gets no guessed signal', readSymbols(['TEST'],{},{TEST:'HTTP 429'})[0].signal===null && /guessed at no price/.test(readSymbols(['TEST'],{},{TEST:'x'})[0].reason));
const local={book:'Your paper book holds TEST. Paper cash is $750.00.',exits:'TEST closes below $95.',fences:'Current fences: test.'};
check('no-key chat labels placeholder unproven', /placeholder/.test(deterministicChat('Is this proven?',packet,local).explanation));
check('no-key chat uses local book', /holds TEST/.test(deterministicChat('What do I hold?',packet,local).explanation));
check('no-key chat refuses invented answer', /won't invent/.test(deterministicChat('What will the weather do?',packet,local).explanation));
_resetCalls(); captured=null;
const chat=await answerChat(packet,'What do I hold?',{fetchFn:okFetch,env:{GEMINI_API_KEY:'test-key'},local});
check('model chat attaches local facts afterward', chat.provider==='gemini' && /holds TEST/.test(chat.localFacts));
check('paper book never enters model prompt', !/holds TEST|750\.00|Paper cash/.test(captured.opts.body), captured.opts.body);
_resetCalls(); let modelCalls=0;
const retired=async()=>{modelCalls++;return {ok:false,status:404,json:async()=>({})}};
const firstRetired=await explain(packet,{fetchFn:retired,env:{GEMINI_API_KEY:'k'},lane:'chat'});
const secondRetired=await explain(packet,{fetchFn:retired,env:{GEMINI_API_KEY:'k'},lane:'chat'});
check('retired model names exact setting', firstRetired.provider==='none' && /GEMINI_CHAT_MODEL/.test(firstRetired.note), JSON.stringify(firstRetired));
check('cooldown prevents retry storm', modelCalls===1 && secondRetired.provider==='none');
check('usage and cooldown persist without key', modelStatus({GEMINI_API_KEY:'k'}).used24h.chat===1 && !JSON.stringify(modelStatus({GEMINI_API_KEY:'secret-value'})).includes('secret-value'));
_resetCalls(); let limitCalls=0;
const limited=async()=>{limitCalls++;return {ok:false,status:429,json:async()=>({})}};
await explain(packet,{fetchFn:limited,env:{GEMINI_API_KEY:'k'}});
await explain(packet,{fetchFn:limited,env:{GEMINI_API_KEY:'k'}});
check('rate limit pauses instead of retrying', limitCalls===1);
console.log(`${n-f}/${n} platform checks pass`);
process.exit(f?1:0);
