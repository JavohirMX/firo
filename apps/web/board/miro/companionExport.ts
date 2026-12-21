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
    `var prev=document.getElementById("firo-miro-hud");if(prev)prev.remove();`,
    `function mkHud(){`,
    `var el=document.createElement("div");el.id="firo-miro-hud";`,
    `el.style.cssText="position:fixed;right:20px;bottom:20px;z-index:2147483647;width:340px;padding:14px 16px;border-radius:12px;background:#16161a;color:#f5f5f7;font:13px/1.4 -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;box-shadow:0 12px 32px rgba(0,0,0,0.35);border:1px solid rgba(255,255,255,0.12)";`,
    `var title=document.createElement("div");title.style.cssText="font-weight:600;margin-bottom:4px;display:flex;justify-content:space-between;align-items:center";`,
    `var label=document.createElement("span");label.textContent="Firo Miro Export";title.appendChild(label);`,
    `var close=document.createElement("button");close.textContent="x";close.style.cssText="background:none;border:none;color:#a0a0ab;cursor:pointer;font-size:15px;padding:0 4px";`,
    `title.appendChild(close);el.appendChild(title);`,
    `var status=document.createElement("div");status.style.cssText="color:#c8c8d2;font-size:12px;margin-bottom:8px";status.textContent="Reading board items...";el.appendChild(status);`,
    `var barWrap=document.createElement("div");barWrap.style.cssText="height:5px;border-radius:99px;background:rgba(255,255,255,0.12);overflow:hidden;margin-bottom:8px";`,
    `var bar=document.createElement("div");bar.style.cssText="height:100%;width:0%;background:#6c5ce7;transition:width 0.15s ease";barWrap.appendChild(bar);el.appendChild(barWrap);`,
    `var actions=document.createElement("div");actions.style.cssText="display:flex;gap:8px;flex-wrap:wrap";el.appendChild(actions);`,
    `document.body.appendChild(el);`,
    `return {el:el,status:status,bar:bar,actions:actions,close:close};`,
    `}`,
    `var hud=mkHud();var cancelled=false;hud.close.onclick=function(){cancelled=true;hud.el.remove();};`,
    `function addBtn(txt,primary,fn){var b=document.createElement("button");b.textContent=txt;b.style.cssText="padding:6px 10px;border-radius:7px;font-size:12px;font-weight:500;cursor:pointer;border:1px solid "+(primary?"#6c5ce7":"rgba(255,255,255,0.2)")+";background:"+(primary?"#6c5ce7":"transparent")+";color:#fff";b.onclick=fn;hud.actions.appendChild(b);return b;}`,
    `function dl(json,name){var blob=new Blob([json],{type:"application/json"});var url=URL.createObjectURL(blob);var a=document.createElement("a");a.href=url;a.download=name;a.style.display="none";document.body.appendChild(a);a.click();setTimeout(function(){a.remove();URL.revokeObjectURL(url);},2000);}`,
    `function slug(s){return (s||"miro-board").toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,64)||"miro-board";}`,
    `function toHex(buf){var u=new Uint8Array(buf);var out="";for(var i=0;i<u.length;i++){var h=u[i].toString(16);out+=h.length<2?"0"+h:h;}return out;}`,
    `function findWid(el){var cur=el;var d=0;while(cur&&cur.nodeType===1&&d<10){if(cur.getAttribute){var w=cur.getAttribute("data-widget-id")||cur.getAttribute("data-item-id");if(w&&/^\\d{6,}$/.test(w.trim()))return w.trim();var id=cur.getAttribute("id");if(id){var m=id.match(/(\\d{10,})/);if(m)return m[1];}}cur=cur.parentElement;d++;}return undefined;}`,
    `function sanitizeHtml(el){var clone=el.cloneNode(true);var bad=clone.querySelectorAll("script,style,noscript,iframe");for(var i=0;i<bad.length;i++){if(bad[i].parentNode)bad[i].parentNode.removeChild(bad[i]);}return clone.innerHTML||"";}`,
    `function fp(s){var h=2166136261;for(var i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619);}return (h>>>0).toString(16)+"_"+s.length;}`,
    `function inHud(el){return Boolean(hud.el&&hud.el.contains(el));}`,
    `var capturedDocs=[];var capturedTables=[];var docKeys={};var tableKeys={};`,
    `function scanDocs(){var added=0;var sels=[".ProseMirror","[role='article']","[data-testid*='doc' i]","[class*='doc' i] [contenteditable='true']"];var seenEls=[];for(var s=0;s<sels.length;s++){var nodes=[];try{nodes=document.querySelectorAll(sels[s]);}catch(e){nodes=[];}for(var i=0;i<nodes.length;i++){var el=nodes[i];if(inHud(el))continue;var nested=false;for(var j=0;j<seenEls.length;j++){if(seenEls[j].contains(el)){nested=true;break;}}if(nested)continue;var txt=(el.textContent||"").replace(/\\s+/g," ").trim();if(!txt)continue;if(s>1&&txt.length<20)continue;seenEls.push(el);var html=sanitizeHtml(el);if(!html)continue;var wid=findWid(el);var key=wid?"w:"+wid:"h:"+fp(txt);if(docKeys[key])continue;docKeys[key]=true;var hEl=el.querySelector("h1,h2,h3");var title=hEl?(hEl.textContent||"").trim():txt.slice(0,80);var rec={id:"dom_doc_"+(capturedDocs.length+1),title:title,html:html,plainText:txt,source:"dom"};if(wid)rec.widgetId=wid;capturedDocs.push(rec);added++;}}return added;}`,
    `function scanTables(){var added=0;var nodes=[];try{nodes=document.querySelectorAll("table,[role='table'],[role='grid']");}catch(e){nodes=[];}for(var i=0;i<nodes.length;i++){var el=nodes[i];if(inHud(el))continue;var rows=[];var hasHeader=false;if(el.tagName&&el.tagName.toLowerCase()==="table"){if(el.querySelector("thead"))hasHeader=true;var trs=el.querySelectorAll("tr");for(var r=0;r<trs.length;r++){var cells=trs[r].querySelectorAll("th,td");if(!cells.length)continue;var row=[];var nonEmpty=false;for(var c=0;c<cells.length;c++){if(r===0&&cells[c].tagName&&cells[c].tagName.toLowerCase()==="th")hasHeader=true;var v=(cells[c].textContent||"").replace(/\\s+/g," ").trim();if(v)nonEmpty=true;row.push(v);}if(nonEmpty)rows.push(row);}}else{var rNodes=el.querySelectorAll("[role='row']");for(var r2=0;r2<rNodes.length;r2++){var cNodes=rNodes[r2].querySelectorAll("[role='columnheader'],[role='gridcell'],[role='cell']");if(!cNodes.length)continue;var row2=[];var nonEmpty2=false;for(var c2=0;c2<cNodes.length;c2++){if(r2===0&&cNodes[c2].getAttribute("role")==="columnheader")hasHeader=true;var v2=(cNodes[c2].textContent||"").replace(/\\s+/g," ").trim();if(v2)nonEmpty2=true;row2.push(v2);}if(nonEmpty2)rows.push(row2);}}if(!rows.length)continue;var wid=findWid(el);var sig=JSON.stringify(rows);var key=wid?"w:"+wid:"t:"+fp(sig);if(tableKeys[key])continue;tableKeys[key]=true;var tRec={id:"dom_table_"+(capturedTables.length+1),title:rows[0].slice(0,3).join(" | ").slice(0,80),rows:rows,headerRow:hasHeader,source:"dom"};if(wid)tRec.widgetId=wid;capturedTables.push(tRec);added++;}return added;}`,
    `(async function(){`,
    `try{`,
    `if(typeof miro==="undefined"||!miro.board||typeof miro.board.get!=="function"){`,
    `hud.status.textContent="Open a Miro board tab first, then run this exporter.";return;}`,
    `var boardTitle="";`,
    `try{if(typeof miro.board.getInfo==="function"){var info=await miro.board.getInfo();if(info&&info.title)boardTitle=String(info.title);}}catch(e){}`,
    `var items=await miro.board.get();`,
    `if(cancelled)return;`,
    `var records=new Array(items.length);var mediaIdx=[];`,
    `for(var i=0;i<items.length;i++){`,
    `var it=items[i];`,
    `var rec=(it&&typeof it.toJSON==="function")?it.toJSON():Object.assign({},it);`,
    `rec.exportIndex=i;`,
    `records[i]=rec;`,
    `if(it&&(it.type==="image"||it.type==="document")&&typeof it.getFile==="function"){mediaIdx.push(i);}`,
    `}`,
    `var hashed=0,failed=0,done=0,total=mediaIdx.length,cursor=0;`,
    `function upd(){hud.status.textContent=total>0?"Hashing media "+done+" / "+total+(failed?" ("+failed+" failed)":""):"Preparing export ("+items.length+" items)...";hud.bar.style.width=(total>0?Math.round(done*100/total):100)+"%";}`,
    `upd();`,
    `async function worker(){`,
    `while(!cancelled){`,
    `var p=cursor++;if(p>=total)return;`,
    `var idx=mediaIdx[p];var it=items[idx];var rec=records[idx];`,
    `try{`,
    `var f=await it.getFile();`,
    `if(f&&typeof f.arrayBuffer==="function"){`,
    `var ab=await f.arrayBuffer();`,
    `rec.mediaSha256=toHex(await crypto.subtle.digest("SHA-256",ab));`,
    `rec.mediaSize=ab.byteLength;`,
    `if(f.type)rec.mediaMime=String(f.type);`,
    `hashed++;`,
    `}else{failed++;rec.mediaError="empty-file";}`,
    `}catch(err){failed++;rec.mediaError=String(err&&err.message?err.message:err);}`,
    `done++;upd();`,
    `}}`,
    `var workers=[];var conc=Math.min(6,total||1);for(var w=0;w<conc;w++)workers.push(worker());`,
    `await Promise.all(workers);`,
    `if(cancelled)return;`,
    `scanDocs();scanTables();`,
    `var fname=slug(boardTitle)+".firo.json";`,
    `function mkJson(){var env={format:"firo-miro-companion",version:1,exportedAt:new Date().toISOString(),boardTitle:boardTitle||undefined,stats:{totalItems:items.length,hashedMedia:hashed,failedMedia:failed,capturedDocs:capturedDocs.length,capturedTables:capturedTables.length},items:records};if(capturedDocs.length)env.capturedDocs=capturedDocs;if(capturedTables.length)env.capturedTables=capturedTables;return JSON.stringify(env);}`,
    `var json=mkJson();`,
    `function showStatus(prefix){hud.status.textContent=prefix+" "+items.length+" items, "+hashed+"/"+total+" media hashed"+(failed?" ("+failed+" failed)":"")+", "+capturedDocs.length+" docs, "+capturedTables.length+" tables.";}`,
    `dl(json,fname);`,
    `hud.bar.style.width="100%";`,
    `showStatus("Done!");`,
    `addBtn("Capture open Doc/Table",false,function(){var d=scanDocs();var t=scanTables();json=mkJson();showStatus(d||t?"Captured +"+d+" doc, +"+t+" table!":"No new Doc/Table found.");});`,
    `addBtn("Download .firo.json",true,function(){json=mkJson();dl(json,fname);showStatus("Downloaded "+fname+" —");});`,
    `addBtn("Copy JSON",false,function(){json=mkJson();if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(json).then(function(){hud.status.textContent="Copied "+items.length+" items to clipboard.";},function(){hud.status.textContent="Clipboard blocked. Use Download .firo.json.";});}});`,
    `}catch(err){`,
    `hud.status.textContent="Export failed: "+String(err&&err.message?err.message:err);`,
    `}`,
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
