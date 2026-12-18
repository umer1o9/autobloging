import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { website } from './helpers.js';

test('knowledge and newsroom navigation escape untrusted source text and offer review actions', async () => {
  const script=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
  const events={}, app={}, node={isConnected:true};
  const modal={open:false,showModal(){this.open=true;},classList:{add(){},remove(){}}};
  const site={...website({url:'https://taaweel.snapkodex.com/'}),id:'isolated'};
  const document={querySelector:s=>s==='#app'?app:modal,getElementById:()=>node,addEventListener:(name,callback)=>events[name]=callback};
  const title='<script>alert(1)</script>';
  const dashboard={user:{name:'Sandbox'},sites:[site],articles:[],topics:[],jobs:[],provider:{ready:false,models:{}}};
  const explorer={groups:[{cluster:'docs',indexed:1,discovered:10,failed:0}],capabilities:[],opportunities:[{url:site.url+'docs',title,headings:[],angle:'Investigate',cluster:'docs',inbound:0}],passages:[]};
  const news={leads:[{title,url:'https://example.com/source',alternates:[]}],desks:['Science'],voices:[{name:'Burhān',brief:'Sources'}]};
  await runInNewContext(`(async()=>{${script}\nselectedSite='isolated';page='explore';render();await loadDesk();})()`,{
    document,Intl,console,setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){},
    fetch:async path=>({ok:true,json:async()=>path.includes('/explore')?explorer:path.includes('/newsroom')?news:dashboard})
  });
  const click=(action,id='0')=>events.click({preventDefault(){},target:{closest:()=>({disabled:false,dataset:{action,id}})}});
  assert.match(node.innerHTML,/Plan article/);
  assert.match(node.innerHTML,/&lt;script&gt;/);
  assert.doesNotMatch(node.innerHTML,/<script>/);
  await click('plan-source');
  assert.match(modal.innerHTML,/Investigate/);
  await click('nav-newsroom');
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(node.innerHTML,/Manage feeds/);
  assert.match(node.innerHTML,/Burhān/);
  assert.doesNotMatch(node.innerHTML,/<script>/);
  await click('news-lead');
  assert.match(modal.innerHTML,/report \| https:\/\/example.com\/source/);
  assert.match(modal.innerHTML,/Queue investigation/);
});
