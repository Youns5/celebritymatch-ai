import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { db, server } from "../server.mjs";

const person = {
  internal_id: "test-person-1",
  wikidata_id: "Q1",
  name: "Test Person",
  description: "Test record",
  category: "Personnalité publique",
  source: "wikidata",
};
db.prepare(`DELETE FROM personalities WHERE internal_id=?`).run(person.internal_id);

const port = 0;
await new Promise(resolve => server.listen(port, "127.0.0.1", resolve));
const address = server.address();
const base = `http://127.0.0.1:${address.port}`;

const post = async (url, body) => {
  const response = await fetch(`${base}${url}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
};

const created = await post("/api/personality", person);
assert.equal(created.status, 200);

const statsResponse = await fetch(`${base}/api/admin/stats`);
assert.equal(statsResponse.status, 200);
const stats = await statsResponse.json();
assert.ok(stats.personalities_discovered >= 1);

const exportResponse = await fetch(`${base}/api/database/celebrities`);
assert.equal(exportResponse.status, 200);
const exported = await exportResponse.json();
assert.ok(Array.isArray(exported));

await new Promise(resolve => server.close(resolve));
db.close();
console.log("OK API serveur, base SQLite et export");
