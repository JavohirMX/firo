/**
 * Cross-browser companion exporter for Miro boards.
 *
 * Works in Chrome, Edge, Safari, and Firefox:
 * - Pure ES2017 async IIFE (no top-level `await`, which fails in Safari).
 * - Downloads a `.firo.json` file directly via Blob + `<a download>`
 *   (no DevTools `copy()` helper dependency or clipboard size limits).
 * - Preserves `miro.board.get()` array order as `exportIndex`.
 * - Computes exact SHA-256 digests (`mediaSha256`) for `image` and `document`
 *   items via `item.getFile()` with a small concurrency pool and progress HUD.
 * - Captures rendered Miro Doc and Table DOM content (with a live
 *   "Capture open Doc/Table" button in the HUD for virtualized widgets).
 */

const buildCompanionExporterBody = (): string =>
  [
    `(function(){`,
    `var D=document,prev=D.getElementById("firo-miro-hud");if(prev)prev.remove();`,
    `function ce(t,c,x){var e=D.createElement(t);if(c)e.style.cssText=c;if(x!=null)e.textContent=x;return e;}`,
    `var el=ce("div","position:fixed;right:20px;bottom:20px;z-index:2147483647;width:340px;padding:14px 16px;border-radius:12px;background:#16161a;color:#f5f5f7;font:13px/1.4 -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;box-shadow:0 12px 32px rgba(0,0,0,0.35);border:1px solid rgba(255,255,255,0.12)");el.id="firo-miro-hud";`,
    `var title=ce("div","font-weight:600;margin-bottom:4px;display:flex;justify-content:space-between;align-items:center");`,
    `title.appendChild(ce("span","","Firo Miro Export"));`,
    `var close=ce("button","background:none;border:none;color:#a0a0ab;cursor:pointer;font-size:15px;padding:0 4px","x");`,
    `title.appendChild(close);el.appendChild(title);`,
    `var status=ce("div","color:#c8c8d2;font-size:12px;margin-bottom:8px","Reading board items...");el.appendChild(status);`,
    `var bw=ce("div","height:5px;border-radius:99px;background:rgba(255,255,255,0.12);overflow:hidden;margin-bottom:8px");`,
    `var bar=ce("div","height:100%;width:0%;background:#6c5ce7;transition:width 0.15s ease");bw.appendChild(bar);el.appendChild(bw);`,
    `var acts=ce("div","display:flex;gap:8px;flex-wrap:wrap");el.appendChild(acts);D.body.appendChild(el);`,
    `var hud={el:el,status:status,bar:bar,actions:acts,close:close},cancelled=false;`,
    `close.onclick=function(){cancelled=true;el.remove();};`,
    `function addBtn(txt,p,fn){var b=ce("button","padding:6px 10px;border-radius:7px;font-size:12px;font-weight:500;cursor:pointer;color:#fff;border:1px solid "+(p?"#6c5ce7":"rgba(255,255,255,0.2)")+";background:"+(p?"#6c5ce7":"transparent"),txt);b.onclick=fn;acts.appendChild(b);return b;}`,
    `function dl(json,name){var u=URL.createObjectURL(new Blob([json],{type:"application/json"})),a=ce("a","display:none");a.href=u;a.download=name;D.body.appendChild(a);a.click();setTimeout(function(){a.remove();URL.revokeObjectURL(u);},2000);}`,
    `function fileName(s){var c=String(s||"").replace(/[<>:"/\\\\|?*\\x00-\\x1f]/g," ").replace(/\\s+/g," ").replace(/^[.\\s]+|[.\\s]+$/g,"").slice(0,120).trim();return c||"miro-board";}`,
    `function toHex(buf){for(var u=new Uint8Array(buf),o="",i=0;i<u.length;i++){var h=u[i].toString(16);o+=h.length<2?"0"+h:h;}return o;}`,
    `function findWid(n){for(var c=n,d=0;c&&c.nodeType===1&&d<10;c=c.parentElement,d++){if(c.getAttribute){var w=c.getAttribute("data-widget-id")||c.getAttribute("data-item-id");if(w&&/^\\d{6,}$/.test(w.trim()))return w.trim();var id=c.getAttribute("id"),m=id&&id.match(/(\\d{10,})/);if(m)return m[1];}}}`,
    `function cleanHtml(n){var cl=n.cloneNode(true),b=cl.querySelectorAll("script,style,noscript,iframe");for(var i=0;i<b.length;i++)if(b[i].parentNode)b[i].parentNode.removeChild(b[i]);return cl.innerHTML||"";}`,
    `function fp(s){for(var h=2166136261,i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619);}return (h>>>0).toString(16)+"_"+s.length;}`,
    `function inHud(n){return !!(el&&el.contains(n));}`,
    `function qa(sel){try{return D.querySelectorAll(sel);}catch(e){return [];}}`,
    `var docs=[],tbls=[],dk={},tk={};`,
    `function scanDocs(){var add=0,sels=[".ProseMirror","[role='article']","[data-testid*='doc' i]","[class*='doc' i] [contenteditable='true']"],seen=[];for(var s=0;s<sels.length;s++){var ns=qa(sels[s]);for(var i=0;i<ns.length;i++){var n=ns[i];if(inHud(n))continue;var sub=false;for(var j=0;j<seen.length;j++)if(seen[j].contains(n)){sub=true;break;}if(sub)continue;var t=(n.textContent||"").replace(/\\s+/g," ").trim();if(!t||(s>1&&t.length<20))continue;seen.push(n);var h=cleanHtml(n);if(!h)continue;var wid=findWid(n),k=wid?"w:"+wid:"h:"+fp(t);if(dk[k])continue;dk[k]=1;var hE=n.querySelector("h1,h2,h3"),r={id:"dom_doc_"+(docs.length+1),title:hE?(hE.textContent||"").trim():t.slice(0,80),html:h,plainText:t,source:"dom"};if(wid)r.widgetId=wid;docs.push(r);add++;}}return add;}`,
    `function scanTables(){var add=0,ns=qa("table,[role='table'],[role='grid']");for(var i=0;i<ns.length;i++){var n=ns[i];if(inHud(n))continue;var rows=[],hdr=false,isT=n.tagName&&n.tagName.toLowerCase()==="table";if(isT&&n.querySelector("thead"))hdr=true;var rns=n.querySelectorAll(isT?"tr":"[role='row']");for(var r=0;r<rns.length;r++){var cns=rns[r].querySelectorAll(isT?"th,td":"[role='columnheader'],[role='gridcell'],[role='cell']");if(!cns.length)continue;var row=[],ne=false;for(var c=0;c<cns.length;c++){var cn=cns[c];if(r===0&&(isT?cn.tagName&&cn.tagName.toLowerCase()==="th":cn.getAttribute("role")==="columnheader"))hdr=true;var v=(cn.textContent||"").replace(/\\s+/g," ").trim();if(v)ne=true;row.push(v);}if(ne)rows.push(row);}if(!rows.length)continue;var wid=findWid(n),k=wid?"w:"+wid:"t:"+fp(JSON.stringify(rows));if(tk[k])continue;tk[k]=1;var tr={id:"dom_table_"+(tbls.length+1),title:rows[0].slice(0,3).join(" | ").slice(0,80),rows:rows,headerRow:hdr,source:"dom"};if(wid)tr.widgetId=wid;tbls.push(tr);add++;}return add;}`,
    `(async function(){`,
    `try{`,
    `if(typeof miro==="undefined"||!miro.board||typeof miro.board.get!=="function"){`,
    `var onMiro=typeof location!=="undefined"&&/(^|\\.)miro\\.com$/i.test(location.hostname||"");`,
    `status.textContent=onMiro?"Miro board SDK isn't ready yet — wait for the board to finish loading (or reload) and try again.":"Open a Miro board tab (miro.com/app/board/...) first, then click Export to Firo.";return;}`,
    `var bt="";try{if(typeof miro.board.getInfo==="function"){var info=await miro.board.getInfo();if(info&&(info.title||info.name))bt=String(info.title||info.name);}}catch(e){}if(!bt&&D.title){var dt=D.title.replace(/\\s*[-–—|]\\s*Miro\\s*$/i,"").trim();if(dt&&!/^miro$/i.test(dt))bt=dt;}`,
    `var items=await miro.board.get();if(cancelled)return;`,
    `if(!items||!items.length){bar.style.width="100%";status.textContent="No items found on this board.";return;}`,
    `var recs=new Array(items.length),mIdx=[];`,
    `for(var i=0;i<items.length;i++){var it=items[i],r=(it&&typeof it.toJSON==="function")?it.toJSON():Object.assign({},it);r.exportIndex=i;recs[i]=r;if(it&&(it.type==="image"||it.type==="document")&&typeof it.getFile==="function")mIdx.push(i);}`,
    `var hashed=0,failed=0,done=0,total=mIdx.length,cur=0;`,
    `function upd(){status.textContent=total?"Hashing media "+done+" / "+total+(failed?" ("+failed+" failed)":""):"Preparing export ("+items.length+" items)...";bar.style.width=(total?Math.round(done*100/total):100)+"%";}`,
    `upd();`,
    `async function worker(){while(!cancelled){var p=cur++;if(p>=total)return;var idx=mIdx[p],it=items[idx],r=recs[idx];try{var f=await it.getFile();if(f&&typeof f.arrayBuffer==="function"){var ab=await f.arrayBuffer();r.mediaSha256=toHex(await crypto.subtle.digest("SHA-256",new Uint8Array(ab)));r.mediaSize=ab.byteLength;if(f.type)r.mediaMime=String(f.type);hashed++;}else{failed++;r.mediaError="empty-file";}}catch(err){failed++;r.mediaError=String(err&&err.message?err.message:err);}done++;upd();}}`,
    `for(var ws=[],w=0,conc=Math.min(6,total||1);w<conc;w++)ws.push(worker());`,
    `await Promise.all(ws);if(cancelled)return;`,
    `scanDocs();scanTables();`,
    `var fname=fileName(bt)+".firo.json";`,
    `function mkJson(){var env={format:"firo-miro-companion",version:1,exportedAt:new Date().toISOString(),boardTitle:bt||undefined,stats:{totalItems:items.length,hashedMedia:hashed,failedMedia:failed,capturedDocs:docs.length,capturedTables:tbls.length},items:recs};if(docs.length)env.capturedDocs=docs;if(tbls.length)env.capturedTables=tbls;return JSON.stringify(env);}`,
    `var json=mkJson();`,
    `function showStatus(pre){status.textContent=pre+" "+items.length+" items, "+hashed+"/"+total+" media hashed"+(failed?" ("+failed+" failed)":"")+", "+docs.length+" docs, "+tbls.length+" tables.";}`,
    `dl(json,fname);bar.style.width="100%";showStatus("Done!");`,
    `addBtn("Capture open Doc/Table",0,function(){var d=scanDocs(),t=scanTables();json=mkJson();showStatus(d||t?"Captured +"+d+" doc, +"+t+" table!":"No new Doc/Table found.");});`,
    `addBtn("Download .firo.json",1,function(){json=mkJson();dl(json,fname);showStatus("Downloaded "+fname+" —");});`,
    `addBtn("Copy JSON",0,function(){json=mkJson();if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(json).then(function(){status.textContent="Copied "+items.length+" items to clipboard.";},function(){status.textContent="Clipboard blocked. Use Download .firo.json.";});}else{status.textContent="Clipboard unavailable. Use Download .firo.json.";}});`,
    `}catch(err){status.textContent="Export failed: "+String(err&&err.message?err.message:err);}`,
    `})();`,
    `})();`,
  ].join("");

/**
 * Single-line cross-browser console fallback (ES2017 async IIFE).
 * Works in Chrome, Edge, Safari, and Firefox DevTools consoles.
 */
export const MIRO_COMPANION_CONSOLE_FALLBACK = buildCompanionExporterBody();

/**
 * Drag-to-bookmarks-bar URL for one-click Miro board export in any browser.
 */
export const MIRO_COMPANION_BOOKMARKLET_URL = `javascript:${encodeURIComponent(
  MIRO_COMPANION_CONSOLE_FALLBACK,
)}`;

/**
 * Backwards-compatible alias pointing to the cross-browser console fallback.
 */
export const MIRO_COMPANION_EXPORT_SCRIPT = MIRO_COMPANION_CONSOLE_FALLBACK;

/**
 * Legacy alias retained for callers referencing the media-hashing script.
 */
export const MIRO_COMPANION_EXPORT_WITH_MEDIA_SCRIPT =
  MIRO_COMPANION_CONSOLE_FALLBACK;
