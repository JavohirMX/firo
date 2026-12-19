/**
 * Cross-browser companion exporter for Miro boards.
 *
 * Works in Chrome, Edge, Safari, and Firefox:
 * - Pure ES2017 async IIFE (no top-level `await`, which fails in Safari).
 * - Downloads a `.firo-miro.json` file directly via Blob + `<a download>`
 *   (no DevTools `copy()` helper dependency or clipboard size limits).
 * - Preserves `miro.board.get()` array order as `exportIndex`.
 * - Computes exact SHA-256 digests (`mediaSha256`) for `image` and `document`
 *   items via `item.getFile()` with a small concurrency pool and progress HUD.
 */

const buildCompanionExporterBody = (): string =>
  [
    `(function(){`,
    `var prev=document.getElementById("firo-miro-hud");if(prev)prev.remove();`,
    `function mkHud(){`,
    `var el=document.createElement("div");el.id="firo-miro-hud";`,
    `el.style.cssText="position:fixed;right:20px;bottom:20px;z-index:2147483647;width:320px;padding:14px 16px;border-radius:12px;background:#16161a;color:#f5f5f7;font:13px/1.4 -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;box-shadow:0 12px 32px rgba(0,0,0,0.35);border:1px solid rgba(255,255,255,0.12)";`,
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
    `var envelope={format:"firo-miro-companion",version:1,exportedAt:new Date().toISOString(),boardTitle:boardTitle||undefined,stats:{totalItems:items.length,hashedMedia:hashed,failedMedia:failed},items:records};`,
    `var json=JSON.stringify(envelope);`,
    `var fname=slug(boardTitle)+"-firo-miro.json";`,
    `dl(json,fname);`,
    `hud.bar.style.width="100%";`,
    `hud.status.textContent="Done! "+items.length+" items, "+hashed+"/"+total+" media hashed"+(failed?" ("+failed+" failed)":"")+". Downloaded "+fname;`,
    `addBtn("Download again",true,function(){dl(json,fname);});`,
    `addBtn("Copy JSON",false,function(){if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(json).then(function(){hud.status.textContent="Copied "+items.length+" items to clipboard.";},function(){hud.status.textContent="Clipboard blocked. Use Download again.";});}});`,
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
