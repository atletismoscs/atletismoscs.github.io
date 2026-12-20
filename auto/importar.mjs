// Importação automática: procura PDFs novos no site da Associação de Atletismo da Madeira,
// lê-os com a própria página de gestão (o mesmo código do botão "Importar PDF") e atualiza dados.json.
import { chromium } from "playwright";
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";

const RAIZ = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const VISTOS = path.join(RAIZ, "auto", "vistos.json");
const PAGINAS = [
  "https://atletismodamadeira.pt/resultados-2/madeira-a-correr/",
  "https://atletismodamadeira.pt/competicao/madeira-a-correr/classificacoes-madeira-a-correr/",
];
// Resultados das provas (Results_…) e classificação geral do Madeira a Correr (Cl_MC_…)
const QUERO = /\/wp-content\/uploads\/20\d\d\/\d\d\/(Results_[^/]+|Cl_MC_[^/]+)\.pdf$/i;
const UA = "Mozilla/5.0 (atletismo-scs importador)";
const GESTAO = (await fs.readdir(RAIZ)).find(f => /^gestao-.*\.html$/.test(f));
const KEY = "scsc-atletismo-v2";

const vistos = JSON.parse(await fs.readFile(VISTOS, "utf8").catch(() => "[]"));
const links = new Set();
for (const p of PAGINAS) {
  const r = await fetch(p, { headers: { "User-Agent": UA } });
  if (!r.ok) throw new Error(`${p}: HTTP ${r.status}`);
  const html = await r.text();
  for (const m of html.matchAll(/href="([^"]+\.pdf)"/gi)) {
    const u = m[1].replace(/^http:/, "https:");
    if (QUERO.test(u)) links.add(u);
  }
}
const novos = [...links].filter(u => !vistos.includes(u));
console.log(`${links.size} PDFs na AAM, ${novos.length} novo(s)`);
if (!novos.length) process.exit(0);

// descarregar
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "aam-"));
const ficheiros = [];
for (const u of novos) {
  const r = await fetch(u, { headers: { "User-Agent": UA } });
  if (!r.ok) { console.log(`✗ ${u}: HTTP ${r.status}`); continue; }
  const f = path.join(tmp, decodeURIComponent(u.split("/").pop()));
  await fs.writeFile(f, Buffer.from(await r.arrayBuffer()));
  ficheiros.push(f);
  console.log(`↓ ${path.basename(f)}`);
}

// servir o site localmente (localhost = modo gestão)
const TIPOS = { ".html": "text/html; charset=utf-8", ".json": "application/json", ".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg", ".js": "text/javascript", ".mjs": "text/javascript" };
const srv = http.createServer(async (req, res) => {
  try {
    const p = path.join(RAIZ, decodeURIComponent(new URL(req.url, "http://x").pathname));
    if (!p.startsWith(RAIZ)) throw 0;
    const b = await fs.readFile(p);
    res.writeHead(200, { "Content-Type": TIPOS[path.extname(p)] || "application/octet-stream" }); res.end(b);
  } catch { res.writeHead(404); res.end(); }
}).listen(0, "127.0.0.1");
await new Promise(r => srv.once("listening", r));
const base = `http://localhost:${srv.address().port}/`;

const atual = JSON.parse(await fs.readFile(path.join(RAIZ, "dados.json"), "utf8"));
const browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
let resultado;
try {
  const page = await browser.newPage();
  page.on("pageerror", e => console.log("erro na página:", e.message));
  await page.goto(base + GESTAO);
  // esperar que a página carregue o dados.json publicado
  await page.waitForFunction(([k, u]) => JSON.parse(localStorage.getItem(k) || "{}").updated === u, [KEY, atual.updated], { timeout: 30000 });
  await page.click("#btnAdmin");
  await page.setInputFiles("#pdfIn", ficheiros);
  // esperar que leia todos os PDFs (as mensagens finais têm ✓, ↳ ou ✗ por ficheiro)
  await page.waitForFunction(n => (document.querySelector("#parseMsg").innerText.match(/^[✓↳✗]/gm) || []).length >= n, ficheiros.length, { timeout: 180000 });
  console.log((await page.innerText("#parseMsg")).trim());
  if (await page.isEnabled("#btnSave")) {
    await page.click("#btnSave");
    await page.waitForFunction(([k, u]) => JSON.parse(localStorage.getItem(k) || "{}").updated !== u, [KEY, atual.updated]);
    resultado = await page.evaluate(k => localStorage.getItem(k), KEY);
  }
} finally { await browser.close(); srv.close(); }

if (resultado) {
  await fs.writeFile(path.join(RAIZ, "dados.json"), resultado);
  console.log("dados.json atualizado");
}
// marcar como vistos (também os que não tinham atletas SCS, para não voltar a lê-los)
await fs.writeFile(VISTOS, JSON.stringify([...vistos, ...novos].sort(), null, 1) + "\n");
