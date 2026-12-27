import { build } from "vite";
import { gzipSync, brotliCompressSync } from "node:zlib";

const {output} = await build({ logLevel:"error" });
const chunks = new Map(output.filter(c=>c.type==="chunk").map(c=>[c.fileName,c]));
const initial = new Set();
function visit(name) {
  if(initial.has(name)) return;
  initial.add(name);
  chunks.get(name).imports.forEach(visit);
}
for(const c of chunks.values()) if(c.isEntry) visit(c.fileName);
const bytes = code => [Buffer.byteLength(code),gzipSync(code).length,brotliCompressSync(code).length];
const totals = [0,0,0], modules = new Map();
for(const name of initial) {
  const c = chunks.get(name);
  const size = bytes(c.code);
  console.log(name,size);
  size.forEach((n,i)=>totals[i]+=n);
  for(const [path,m] of Object.entries(c.modules)) {
    const label = path.split("node_modules/")[1]?.split("/")[0] || path.split("/").at(-1);
    modules.set(label,(modules.get(label)||0)+m.renderedLength);
  }
}
console.log("Initial bytes (raw/gzip/Brotli)",totals);
console.log("Largest initial sources (Rollup rendered length)",[...modules].sort((a,b)=>b[1]-a[1]).slice(0,15));
console.log("Deferred chunks", [...chunks.values()].filter(c=>!initial.has(c.fileName)).sort((a,b)=>b.code.length-a.code.length).slice(0,8).map(c=>[c.name,Buffer.byteLength(c.code)]));
