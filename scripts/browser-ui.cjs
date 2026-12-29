// Exercise the compiled Next UI over loopback, with a private DevTools pipe.
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const http = require('node:http');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function run() {
  const target = new URL(process.env.DATABASE_URL);
  if (target.host !== 'localhost:5433' || target.pathname !== '/knowledge_test' ||
      target.username !== 'knowledge_app' || process.env.REDIS_URL !== 'redis://localhost:6379/1' ||
      process.env.MINIO_ENDPOINT !== 'http://localhost:9000' ||
      process.env.NODE_ENV !== 'test' || process.env.EMAIL_PROVIDER !== 'mock') throw Error('Test stack required');
  const executable = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/google-chrome','/usr/bin/chromium']
    .find(path => path && fs.existsSync(path));
  if (!executable) throw Error('Set CHROME_PATH');
  const dir = join(__dirname, '../apps/web');
  const next = require('../apps/web/node_modules/next')({ dev: false, dir, hostname: '127.0.0.1' });
  await next.prepare();
  const handle = next.getRequestHandler();
  const { createApiApp } = require('../apps/api-server/dist/app');
  const { createCollabServer } = require('../apps/collab-server/dist/server');
  const { MockEmailTransport } = require('../packages/email/dist');
  // The factory constructs a fresh mock for every send. Keep one test inbox.
  const inbox = new MockEmailTransport();
  const send = MockEmailTransport.prototype.send;
  MockEmailTransport.prototype.send = send.bind(inbox);
  const { startPgBoss, stopPgBoss } = require('../packages/jobs/dist');
  await startPgBoss('producer');
  const app = createApiApp();
  const collab = createCollabServer();
  const server = http.createServer((req, res) => {
    if (!req.url.startsWith('/api/v1/')) return handle(req,res);
    const route = req.url.split('?')[0].split('/').slice(2,5).map(x=>x.length > 22 ? 'id' : x).join('/');
    res.on('finish', () => console.log(req.method, route, res.statusCode));
    app(req,res);
  });
  async function bind(s,port=0) {
    s.listen(port, '127.0.0.1');
    await once(s,'listening');
    return 'http://127.0.0.1:' + s.address().port;
  }
  await bind(collab.server,3001);
  process.env.COLLAB_INTERNAL_URL = await bind(collab.internalServer);
  const origin = process.env.WEB_APP_URL = await bind(server);
  const profile = fs.mkdtempSync(join(tmpdir(), 'skp-ui-'));
  const chrome = spawn(executable, ['--headless=new','--remote-debugging-pipe','--user-data-dir='+profile,
    '--no-first-run','--disable-background-networking','--disable-sync','--window-size=1500,950','about:blank'],
    { windowsHide:true,stdio:['ignore','ignore','ignore','pipe','pipe'] });
  let sequence=0, buffer='', sessionId;
  const pending=new Map();
  chrome.stdio[4].setEncoding('utf8').on('data',chunk=>{
    const messages=(buffer+chunk).split('\0');
    buffer=messages.pop();
    for (const message of messages) {
      const packet=JSON.parse(message);
      pending.get(packet.id)?.(packet);
    }
  });
  const call=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++sequence;
    const timer=setTimeout(()=>{pending.delete(id);reject(Error(method+' timeout'))},12000);
    pending.set(id,packet=>{
      clearTimeout(timer);
      pending.delete(id);
      if (packet.error) reject(Error(method+' failed'));
      else resolve(packet.result);
    });
    chrome.stdio[3].write(JSON.stringify({method,params,id,sessionId})+'\0');
  });
  async function evaluate(expression) {
    const value=await call('Runtime.evaluate',{expression,returnByValue:true,userGesture:true});
    if(value.exceptionDetails) throw Error('Page evaluation failed');
    return value.result.value;
  }
  const wait=async (condition,label)=>{
    for(let n=0;n<100;n++){
      if(await evaluate(condition).catch(()=>false))return;
      await delay(140);
    }
    console.log(await evaluate("({path:location.pathname.replace(/[a-f0-9-]{30,}/g,'id'), heading:document.querySelector('h1')?.textContent, fields:[...document.querySelectorAll('input')].map(e=>e.type), errors:[...document.querySelectorAll('[role=alert]')].length})"));
    throw Error('UI timeout at '+label);
  };
  const query=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const click=async selector=>{
    await wait(query(selector)+' && !'+query(selector)+'.disabled',selector);
    await evaluate(query(selector)+'.click()');
  };
  const fill=async(selector,value)=>{
    await wait('!!'+query(selector),selector);
    await evaluate('(()=>{const el='+query(selector)+';Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,'+
      JSON.stringify(value)+');el.dispatchEvent(new Event("input",{bubbles:true}))})()');
  };
  const navigate=async path=>{
    await call('Page.navigate',{url:origin+path});
    await wait('location.pathname==='+JSON.stringify(path.split('?')[0])+' && document.readyState==="complete"','page load');
    await delay(650);
  };
  try {
    const {targetId}=await call('Target.createTarget',{url:'about:blank'});
    sessionId=(await call('Target.attachToTarget',{targetId,flatten:true})).sessionId;
    const email=randomUUID()+'@example.com', password=randomUUID()+'Aa1!';
    await navigate('/register');
    await fill('input[autocomplete=name]','Synthetic Owner');
    await fill('input[type=email]',email);
    await fill('input[type=password]',password);
    await click('button[type=submit]');
    await wait('location.pathname==="/workspaces/new"','registration');
    const mail=inbox.getSentMessages().find(m=>m.to===email);
    const verification=mail?.text?.match(/\/verify-email\?token=[^\s]+/)?.[0];
    if(!verification) throw Error('Missing mock verification');
    await navigate(verification);
    await wait('document.body.textContent.includes("Email Verified!")','email verification');
    await navigate('/workspaces/new');
    await fill('form input[type=text]','Alpha UI');
    await click('form button[type=submit]');
    await click('[aria-label="Create top-level document"]');
    await fill('[aria-label="Document title"]','UI baseline');
    await click('[role=dialog] button[type=submit]');
    await wait("!!document.querySelector('.ProseMirror[contenteditable=true]')",'editor admission');
    await fill('[aria-label="Document Title"]','Revised title');
    await evaluate("document.querySelector('.ProseMirror').focus();document.execCommand('insertText',false,'Persisted UI content')");
    await delay(800);
    await click('[aria-label="Save Version"]');
    await wait('document.body.innerText.includes("Version checkpoint created")','checkpoint');
    await click('[aria-label="Version History"]');
    await wait('document.body.innerText.includes("Preview")','history');
    await click('[aria-label="Version History"]');
    await click('[aria-label="Manage Document Permissions"]');
    await wait('document.body.innerText.includes("No explicit permission overrides")','ACL');
    await click('[aria-label="Close permissions modal"]');
    const path=await evaluate('location.pathname');
    await navigate(path);
    await wait("document.querySelector('.ProseMirror')?.innerText.includes('Persisted UI content') && document.querySelector('[aria-label=\"Document Title\"]')?.value==='Revised title'",'reload');
    await navigate(path.split('/documents/')[0]+'/members');
    await wait("document.body.innerText.includes('Invite Member')",'members');
    await evaluate("Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes('Invite Member')).click()");
    await click('[role=dialog] button[type=submit]');
    await wait('!!document.querySelector("[aria-label=\'Invitation link\']")','shareable invitation');
    await click('[aria-label="Close dialog"]');
    await click('[aria-label="User account menu"]');
    await evaluate("Array.from(document.querySelectorAll('[role=menuitem],button')).find(b=>b.textContent.trim()==='Logout').click()");
    await wait("location.pathname==='/login'",'logout');
    await fill('input[type=email]',email);
    await fill('input[type=password]',password);
    await click('button[type=submit]');
    await wait("location.pathname.startsWith('/workspaces/')",'login');
    console.log('PASS compiled Next registration, mock verification, workspace, document, edit, checkpoint, history, ACL, reload, invitation, logout and login');
  } finally {
    MockEmailTransport.prototype.send = send;
    chrome.kill();
    await once(chrome,'exit').catch(()=>{});
    fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});
    server.close();
    server.closeAllConnections();
    await collab.drain();
    await stopPgBoss();
    await next.close();
  }
}
run().then(()=>process.exit(0)).catch(e=>{console.error(e.message);process.exit(1)});
