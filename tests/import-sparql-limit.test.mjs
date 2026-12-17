import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "celebritymatch-import-test-"));
const dbPath = path.join(tempDir, "test.sqlite");
const rows = Array.from({ length: 4 }, (_, index) => ({
  p: { value: `http://www.wikidata.org/entity/Q${index + 1}` },
  labelEn: { value: `Person ${index + 1}` },
  img: { value: `https://commons.wikimedia.org/wiki/Special:FilePath/Person_${index + 1}.jpg` },
  sl: { value: "10" },
}));

const endpoint = http.createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const query = new URLSearchParams(body).get("query") || "";
  const [, limit, offset] = query.match(/LIMIT (\d+) OFFSET (\d+)/) || [];
  const bindings = rows.slice(Number(offset), Number(offset) + Number(limit));
  res.writeHead(200, { "content-type": "application/sparql-results+json" });
  res.end(JSON.stringify({ results: { bindings } }));
});

try {
  await new Promise(resolve => endpoint.listen(0, "127.0.0.1", resolve));
  const endpointUrl = `http://127.0.0.1:${endpoint.address().port}/sparql`;
  const child = spawn(process.execPath, ["tools/import-sparql-bulk.mjs"], {
    cwd: root,
    env: {
      ...process.env,
      CELEBRITY_DB: dbPath,
      MAX_PEOPLE: "2",
      PAGE_SIZE: "1000",
      PARTS: "Q1",
      WIKIDATA_SPARQL_URL: endpointUrl,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
  child.stderr.setEncoding("utf8").on("data", chunk => { output += chunk; });
  const exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  assert.equal(exitCode, 0, output);

  const db = new Database(dbPath, { readonly: true });
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM personalities").get().count, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM portraits").get().count, 2);
  assert.equal(db.prepare("SELECT status FROM import_jobs ORDER BY id DESC LIMIT 1").get().status, "completed");
  assert.equal(db.prepare("SELECT offset_done FROM import_partitions WHERE partition='Q1'").get().offset_done, 2);
  db.close();
  console.log("OK import Wikidata limité à la cible configurée");
} finally {
  await new Promise(resolve => endpoint.close(resolve));
  fs.rmSync(tempDir, { recursive: true, force: true });
}
