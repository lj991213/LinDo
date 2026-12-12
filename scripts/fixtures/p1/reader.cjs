// Exercise the built reader, tabs and persistence with local, deterministic Discourse data.
const { chromium } = require("playwright");
const path = require("node:path");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const root = path.resolve(process.argv[2] || "desktop-tauri/dist");
const win = process.platform === "win32";
const os = require("node:os");
const local = "http://127.0.0.1:41277";
async function exercise(profile, phase) {
  const context = await chromium.launchPersistentContext(profile, {
    ...(win ? {channel:"msedge"} : {executablePath:process.env.P1_CHROME}),
    viewport: { width: 1440, height: 920 }, serviceWorkers: "block", headless:true
  });
  try {
    const page = context.pages()[0];
    const tabs = phase === "tabs";
    page.setDefaultTimeout(6000);
    page.on("pageerror", e => console.error("error", e.message));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      const file = path.resolve(root, "." + (url.pathname === "/" ? "/index.html" : url.pathname));
      if (url.origin !== local || !file.startsWith(root+path.sep) || !fs.existsSync(file)) return route.abort();
      await route.fulfill({path:file});
    });
    await page.addInitScript(({tabs, phase}) => {
      const paging = phase === "pagination";
      const total = paging ? 1500 : 40;
      window.pageRequests = [];
      const topic = id => ({id, title:"测试话题"+id, posts_count:total, highest_post_number:total, posters:[]});
      function response(url) {
        if (url.pathname === "/latest.json") return {topic_list:{topics:[topic(711),topic(712)]},users:[]};
        const match = url.pathname.match(/^\/t\/(71[12])/);
        if (match) {
          const id = +match[1];
          const stream = Array.from({length:total}, (_,i)=>id*10000+i+1);
          const requested = url.searchParams.getAll("post_ids[]").map(Number);
          const ids = requested.length ? requested : paging ? stream.slice(800,820) : stream;
          const posts = ids.map(postId=>({id:postId,post_number:postId%10000,username:"测试者",
            cooked:("<p>楼层"+(postId%10000)+"，用于测试阅读位置。</p>").repeat(4) }));
          return {...topic(id),post_stream:{stream,posts}};
        }
        return {};
      }
      let seq=0;
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {unregisterListener() {}};
      window.__TAURI_INTERNALS__ = {
        metadata: {currentWindow:{label:"main"},currentWebview:{label:"main"}},
        transformCallback: () => ++seq, unregisterCallback() {}, convertFileSrc: x => x,
        async invoke(cmd,args){
          if(cmd==="bootstrap_state")return {platform:"windows",isAuthorized:true,state:{
            currentUser:phase==="other" ? {userId:48,username:"other"} : {userId:42,username:"reader"},readFloors:{"711":36},
            preferences:{autoOpenFirstTopic:phase==="auto",enableAnimations:false,keepOpenTopics:tabs,rememberReadingFloor:phase!=="disabled"}}};
          if (cmd==="site_request" && paging && args.url.includes("/posts.json?")) {
            window.pageRequests.push(new URL(args.url).searchParams.getAll("post_ids[]").map(Number));
            await new Promise(resolve=>{window.completePage=resolve;});
          }
          if(cmd==="site_request")return {status:200,body:JSON.stringify(response(new URL(args.url)))};
          return {};
        }
      };
    },{tabs,phase});
    const row = page.locator('[data-floor="17"]').first();
    const open = async id => {
      await page.locator('[data-topic-id="'+id+'"]').first().click();
      if (tabs) await page.locator('[data-active="true"]',{hasText:"测试话题"+id}).first().waitFor();
      await row.waitFor();
      await page.waitForTimeout(700);
    };
    const read = () => row.evaluate(el=>{
      const root=el.closest(".lindo-reader-scroll");
      if(!root)throw Error("Missing scroll area");
      return {scroll:Math.round(root.scrollTop), offset:Math.round(el.getBoundingClientRect().top-root.getBoundingClientRect().top)};
    });
    const go = async () => {
      await row.evaluate(el=>el.scrollIntoView({block:"start",behavior:"instant"}));
      await page.waitForTimeout(750);
    };
    try {
      await page.goto(local);
      if (phase === "pagination") return await exercisePagination(page);
      if (phase === "auto") {
        await row.waitFor();
        await page.waitForTimeout(800);
      } else {
        await open(711);
      }
      const first = await read();
      if (!tabs) {
        console.log(JSON.stringify({phase, first}));
        return first;
      }
      await go();
      const at17 = await read();
      assert(at17.scroll>1000 && Math.abs(at17.offset)<180, "fixture did not reach floor 17");
      await open(712);
      await open(711);
      const switchBack = await read();
      await page.getByRole("button",{name:"关闭帖子：测试话题711",exact:true}).click();
      await page.waitForTimeout(500);
      await open(711);
      const reopen = await read();
      await go();
      await page.reload();
      await open(711);
      const reload = await read();
      const result={platform:process.platform,browser:context.browser()?.version(),first,at17,switchBack,reopen,reload};
      console.log(JSON.stringify(result));
      await go();
      return result;
    } catch (e) {
      console.error((await page.locator('body').innerText()).slice(0,230));
      throw e;
    }
  } finally { await context.close(); }
}

async function exercisePagination(page) {
  await page.locator('[data-topic-id="711"]').first().click();
  const floor = n => page.locator('[data-floor="'+n+'"]').first();
  await floor(801).waitFor();
  const root = page.locator(".lindo-reader-scroll").first();
  await page.waitForTimeout(700);
  const top = n => floor(n).evaluate(el=>el.getBoundingClientRect().top);
  const before = await top(801);
  await root.evaluate(el=>el.dispatchEvent(new WheelEvent("wheel",{deltaY:-90,bubbles:true})));
  const earlier = page.locator("[data-lazy-reader-loading]").first();
  await earlier.waitFor();
  const label = await earlier.innerText();
  const pending = await top(801);
  await page.evaluate(()=>window.completePage());
  await floor(781).waitFor();
  await page.waitForTimeout(600);
  const after = await top(801);
  // Settle offscreen height estimates just outside the prefetch threshold first.
  const fast = process.argv.includes("--fast-scroll");
  if (!fast) {
    await root.evaluate(el=>{el.scrollTop=el.scrollHeight-el.clientHeight-800;});
    await page.waitForTimeout(500);
  }
  const height = await root.evaluate(el=>{el.scrollTop=el.scrollHeight;return el.scrollHeight;});
  const later = page.locator("[data-reader-loading-bottom]");
  await later.waitFor();
  const nextLabel = await later.innerText();
  await page.waitForTimeout(350);
  const loadingHeight = await root.evaluate(el=>el.scrollHeight);
  const retreat = await root.evaluate(el=>Math.round(el.scrollHeight-el.clientHeight-el.scrollTop));
  const hiddenHeight = await later.evaluate(el=>{
    const scroller=el.closest(".lindo-reader-scroll");
    el.style.display="none";
    const h=scroller.scrollHeight;
    el.style.removeProperty("display");
    return h;
  });
  if (process.argv.includes("--move-away")) {
    await root.evaluate(el=>{el.scrollTop-=750;});
    await page.waitForTimeout(400);
    assert(await root.evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop>350),"the reader pulled the user back to the end");
  }
  const visibleFloor = await root.evaluate(el=>{
    const box=el.getBoundingClientRect();
    const row=[...el.querySelectorAll("[data-floor]")].find(item=>{
      const bounds=item.getBoundingClientRect();
      return bounds.top>=box.top+80 && bounds.bottom<=box.bottom;
    });
    return Number(row?.dataset.floor);
  });
  assert(visibleFloor>800 && visibleFloor<=820,"no visible floor at the lower edge");
  const tailBefore = await top(visibleFloor);
  await page.evaluate(()=>window.completePage());
  await floor(840).waitFor();
  await page.waitForTimeout(500);
  const tailAfter = await top(visibleFloor);
  const requests = await page.evaluate(()=>window.pageRequests.map(ids=>ids.map(id=>id%10000)));
  console.log(JSON.stringify({before,pending,after,label,nextLabel,height,loadingHeight,hiddenHeight,retreat,visibleFloor,tailBefore,tailAfter,batches:requests.map(r=>[r[0],r.length])}));
  assert.deepEqual(requests,[781,821].map(start=>Array.from({length:20},(_,i)=>start+i)));
  assert(Math.abs(before-pending)<=1 && Math.abs(before-after)<=1, "earlier pages shifted the reader");
  assert(Math.abs(tailBefore-tailAfter)<=1,"later pages shifted the reader");
  if (!fast) assert.equal(loadingHeight,height,"loading inserted extra scroll space");
  assert.equal(hiddenHeight,loadingHeight,"removing the loading hint changed the list height");
  assert(retreat<=1,"height estimates moved the viewport back from the end before the response");
  assert.equal(label,"加载中");
  assert.equal(nextLabel,"加载中");
}

async function main() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "lindo-p1-"));
  try {
    if (process.argv.includes("--pagination")) return await exercise(profile,"pagination");
    const {first,switchBack,reopen,reload} = await exercise(profile,"tabs");
    const restart = await exercise(profile,"single");
    const auto = await exercise(profile,"auto");
    const other = await exercise(profile,"other");
    const disabled = await exercise(profile,"disabled");
    assert(first.scroll < 5 && other.scroll < 5 && disabled.scroll < 5, "stale or cross-account position");
    const failures=Object.entries({switchBack,reopen,reload,restart,auto}).filter(([,p])=>Math.abs(p.offset)>120);
    console.log(JSON.stringify({failedSteps:failures.map(([name])=>name)}));
    assert(!failures.length, "reader lost floor 17");
  } finally {
    fs.rmSync(profile, { recursive:true, force:true, maxRetries:5, retryDelay:200 });
  }
}
main().catch(e=>{console.error(e);process.exitCode=1});
