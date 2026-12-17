import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

process.env.NODE_ENV = "test";
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "celebritymatch-import-api-"));
process.env.CELEBRITY_DB = path.join(tempDir, "test.sqlite");
process.env.IMPORT_TARGET = "2";
process.env.PARTS = "Q1";
process.env.PAGE_SIZE = "1000";

const rows = [1, 2].map(index => ({
  p: { value: `http://www.wikidata.org/entity/Q${index}` },
  labelEn: { value: `Person ${index}` },
  img: { value: `https://example.com/Person_${index}.jpg` },
  sl: { value: "10" },
}));
const endpoint = http.createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const query = new URLSearchParams(body).get("query") || "";
  const [, limit, offset] = query.match(/LIMIT (\d+) OFFSET (\d+)/) || [];
  res.writeHead(200, { "content-type": "application/sparql-results+json" });
  res.end(JSON.stringify({ results: { bindings: rows.slice(Number(offset), Number(offset) + Number(limit)) } }));
});

let appServer;
let db;
try {
  await new Promise(resolve => endpoint.listen(0, "127.0.0.1", resolve));
  process.env.WIKIDATA_SPARQL_URL = `http://127.0.0.1:${endpoint.address().port}/sparql`;
  const app = await import("../server.mjs");
  ({ server: appServer, db } = app);
  await new Promise(resolve => appServer.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${appServer.address().port}`;

  const start = await fetch(`${base}/api/import/start`, { method: "POST" });
  assert.equal(start.status, 202);
  const result = await start.json();
  assert.equal(result.target, 2);

  const deadline = Date.now() + 20_000;
  let count = 0;
  let job;
  while (Date.now() < deadline) {
    count = db.prepare("SELECT COUNT(*) AS count FROM personalities").get().count;
    job = db.prepare("SELECT status FROM import_jobs ORDER BY id DESC LIMIT 1").get();
    if (count === 2 && job?.status === "completed") break;
    if (job?.status === "failed") throw new Error("The spawned import failed");
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(count, 2);
  assert.equal(job?.status, "completed");
  const resume = await fetch(`${base}/api/import/resume`, { method: "POST" });
  assert.equal(resume.status, 409);
  console.log("OK import Wikidata piloté par l'API admin");
} finally {
  if (appServer?.listening) await new Promise(resolve => appServer.close(resolve));
  db?.close();
  await new Promise(resolve => endpoint.close(resolve));
  fs.rmSync(tempDir, { recursive: true, force: true });
}
