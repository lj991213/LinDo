import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
const body=readFileSync(new URL('../composeApp/src/androidMain/assets/visible-login-session.js',import.meta.url),'utf8');
const inspect=readFileSync(new URL('../composeApp/src/androidMain/assets/visible-forum-page.js',import.meta.url),'utf8');
const user={id:42,username:'reader',name:'Reader'};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function page({path='/',challenge=false,preload=null,response,legacyThrows=false,scriptPreload=false,readyState='complete',embeddedWidget=false,csrf=true,forum=false}={}) {
 let now=0,calls=0;
 const context=vm.createContext({location:{origin:'https://linux.do',pathname:path},
  document:{readyState,title:'LINUX DO',querySelector:s=>s.includes('csrf-token')?(csrf?{content:'csrf'}:null):s.includes('data-discourse-setup')?(forum?{}:null):challenge || (embeddedWidget && s.includes('.cf-turnstile'))?{}:null,
   getElementById:()=>preload?{textContent:scriptPreload?JSON.stringify({currentUser:preload}):'',getAttribute:()=>scriptPreload?null:JSON.stringify({currentUser:preload})}:null},
  Date:{now:()=>now,parse:Date.parse},AbortController,setTimeout:()=>1,clearTimeout:()=>{},
  fetch:async()=>{calls++;return response?response(calls):{ok:true,status:200,headers:{get:()=>null},json:async()=>({current_user:user})};}});
 context.window=context;
 if(legacyThrows) context.Discourse={__container__:{lookup(){throw Error('legacy removed');}}};
 return {poll(owner='unchanged-cookie',localOnly=false,settle=false){return JSON.parse(vm.runInContext(body+'('+JSON.stringify(owner)+','+inspect+','+localOnly+','+settle+')',context));},
  tick(ms){now+=ms;},get calls(){return calls;},context};
}
test('string and object preloads both complete immediately without requests',()=>{
 for(const preload of [user,JSON.stringify(user)]) {const p=page({preload});assert.equal(p.poll().user.username,'reader');assert.equal(p.calls,0);}
});
test('modern Discourse JSON script completes on the authenticated homepage without an extra network request',()=>{
 for(const preload of [user,JSON.stringify(user)]) {
  const p=page({preload,scriptPreload:true,legacyThrows:true,readyState:'interactive',embeddedWidget:true});
  assert.equal(p.poll().state,'ready');assert.equal(p.poll().user.username,'reader');assert.equal(p.calls,0);
 }
});
test('a document still parsing and real interstitial never complete from a stale preload',()=>{
 for(const options of [{readyState:'loading'},{challenge:true}]) {
  const p=page({preload:user,scriptPreload:true,...options});assert.notEqual(p.poll().state,'ready');assert.equal(p.calls,0);
 }
});
test('unchanged session cookie and missing/throwing legacy API still complete',async()=>{
 const p=page({legacyThrows:true});assert.equal(p.poll().state,'waiting');await flush();assert.equal(p.poll().state,'ready');assert.equal(p.calls,1);
});
test('polling is single flight and a resolved response never refetches',async()=>{
 let finish;const pending=new Promise(r=>finish=r);const p=page({response:()=>pending});
 for(let i=0;i<10;i++)p.poll();assert.equal(p.calls,1);
 finish({ok:true,status:200,headers:{get:()=>null},json:async()=>({current_user:user})});await flush();
 for(let i=0;i<10;i++)assert.equal(p.poll().state,'ready');assert.equal(p.calls,1);
});
test('login, OTP and Cloudflare pages do not get background probes',()=>{
 for(const path of ['/login','/session/otp/token','/auth/google_oauth2','/user-api-key/new']){const p=page({path});assert.equal(p.poll().state,'login');assert.equal(p.calls,0);}
 const p=page({challenge:true});assert.equal(p.poll().state,'challenge');assert.equal(p.calls,0);
});
test('guest responses never become authenticated just because a cookie exists',async()=>{
 const p=page({response:()=>({ok:false,status:401,headers:{get:()=>null}})});p.poll();await flush();
 assert.equal(p.poll('existing-cookie').state,'waiting');await flush();
 assert.equal(p.poll('existing-cookie').state,'guest');const count=p.calls;for(let i=0;i<10;i++)p.poll('existing-cookie');assert.equal(p.calls,count);
});
test('429 waits two seconds by default and retries only once',async()=>{
 const p=page({response:()=>({ok:false,status:429,headers:{get:()=>null}})});p.poll();await flush();
 p.tick(1999);p.poll();assert.equal(p.calls,1);p.tick(1);p.poll();await flush();assert.equal(p.calls,2);
 assert.equal(p.poll().state,'error');p.tick(100000);p.poll();assert.equal(p.calls,2);
});
test('long Retry-After never triggers a short immediate retry',async()=>{
 const p=page({response:()=>({ok:false,status:429,headers:{get:k=>k==='Retry-After'?'120':null}})});p.poll();await flush();
 assert.equal(p.poll().state,'error');p.tick(2000);p.poll();assert.equal(p.calls,1);
});
test('session change discards an older pending user response',async()=>{
 let finish;const p=page({response:n=>n===1?new Promise(r=>finish=r):{ok:true,status:200,headers:{get:()=>null},json:async()=>({current_user:{id:43,username:'second'}})}});
 p.poll('first');p.poll('second');await flush();
 finish({ok:true,status:200,headers:{get:()=>null},json:async()=>({current_user:user})});await flush();
 assert.equal(p.poll('second').user.username,'second');
});

test('a denied session lookup never repeats when the user keeps the window open',async()=>{
 const p=page({response:()=>({ok:false,status:403,headers:{get:()=>null}})});
 p.poll();await flush();p.tick(60000);
 assert.equal(p.poll().state,'denied');assert.equal(p.calls,1);
});

test('a recognized forum document can confirm the user without a CSRF meta tag',async()=>{
 const forumPage=page({csrf:false,forum:true});
 forumPage.poll();await flush();
 assert.equal(forumPage.poll().state,'ready');assert.equal(forumPage.calls,1);
 const blank=page({csrf:false});assert.equal(blank.poll().state,'idle');assert.equal(blank.calls,0);
});

test('a blocked identity lookup is distinct from the visible page and only a manual retry repeats it',async()=>{
 const p=page({response:n=>n===1?{status:403,headers:{get:()=>'challenge'}}:{ok:true,status:200,headers:{get:()=>null},json:async()=>({current_user:user})}});
 p.poll();await flush();for(let i=0;i<5;i++)assert.equal(p.poll().state,'lookupChallenge');assert.equal(p.calls,1);
 p.poll('manual');await flush();assert.equal(p.poll('manual').state,'ready');assert.equal(p.calls,2);
});

test('early login navigation signals read the document only and never start or reset an HTTP probe',async()=>{
 const ready=page({preload:user,scriptPreload:true});
 assert.equal(ready.poll('doc',true).state,'ready');
 assert.equal(ready.calls,0);
 const p=page();
 for(let i=0;i<6;i++) p.poll('early',true);
 assert.equal(p.calls,0);
 assert.equal(p.poll('normal').state,'waiting');
 await flush();
 p.poll('early',true);
 assert.equal(p.poll('normal').state,'ready');
 assert.equal(p.calls,1);
});

test('Android login keeps the live document through boot without another HTTP lookup',()=>{
 const p=page({preload:user,readyState:'interactive'});
 assert.equal(p.poll('a',true,true).state,'settling');
 p.tick(250);p.context.document.readyState='complete';
 p.context.getComputedStyle=()=>({display:'block'});
 assert.equal(p.poll('a',false,true).state,'settling');
 p.context.getComputedStyle=()=>({display:'none'});
 assert.equal(p.poll('a',true,true).user.id,user.id);
 assert.equal(p.calls,0);
});
test('a stuck subresource cannot trap Android login or turn a later challenge into success',()=>{
 const p=page({preload:user,readyState:'interactive'});
 assert.equal(p.poll('a',false,true).state,'settling');
 p.tick(2000);
 assert.equal(p.poll('b',false,true).state,'settling');
 p.tick(2000);
 assert.equal(p.poll('b',false,true).state,'ready');
 p.context.document.title='Just a moment...';
 assert.equal(p.poll('b',false,true).state,'challenge');
 p.context.location.pathname='/login';
 assert.equal(p.poll('b',false,true).state,'login');
 assert.equal(p.calls,0);
});

test('Android reuses a successful session lookup while the page completes',async()=>{
 const p=page({readyState:'interactive'});
 assert.equal(p.poll('a',false,true).state,'waiting');
 await flush();
 for(let i=0;i<4;i++){
  p.tick(250);
  assert.equal(p.poll('a',false,true).state,'settling');
 }
 p.context.document.readyState='complete';
 assert.equal(p.poll('a',false,true).user.id,user.id);
 assert.equal(p.calls,1);
});

test('login challenges are observable without sending a session lookup or leaving login',()=>{
 for(const path of ['/login','/session/otp/redacted']){
  const p=page({path,challenge:true});
  assert.equal(p.poll().state,'login');
  assert.equal(p.poll().challengePage,true);
  assert.equal(p.calls,0);
  assert.equal(page({path}).poll().challengePage,false);
 }
});
test('session lookup skips a zero or stale Retry-After before choosing a reset or body hint',async()=>{
 for(const [retry,reset,seconds,source] of [
  ['0','8',8,'rate-limit-reset'],['Wed, 21 Oct 2015 07:28:00 GMT','1900000008',8,'rate-limit-reset'],
  ['2','8',2,'retry-after'],['0','0',7,'body']
 ]){
  const p=page({response:()=>({status:429,
   headers:new Headers({'Retry-After':retry,'X-RateLimit-Reset':reset}),
   json:async()=>({extras:{wait_seconds:6.5}})})});
  p.tick(1900000000000);
  p.poll();await flush();
  assert.equal(p.poll().waitSource,source);
  assert.equal(p.poll().waitMs,seconds*1000);
  p.tick(seconds*1000-1);p.poll();assert.equal(p.calls,1);
  p.tick(1);p.poll();await flush();assert.equal(p.calls,2);
  assert.equal(p.poll().state,'error');
 }
});
