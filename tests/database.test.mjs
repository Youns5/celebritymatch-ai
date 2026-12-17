import assert from "node:assert/strict";
import fs from "node:fs";

const db = JSON.parse(fs.readFileSync(new URL("../data/celebrities.json", import.meta.url), "utf8"));

assert.ok(Array.isArray(db));
const ids = new Set();
for (const person of db) {
  assert.ok(person.id && person.name);
  assert.ok(!ids.has(person.id), `Identifiant en double : ${person.id}`);
  ids.add(person.id);
  assert.ok(Array.isArray(person.descriptors) && person.descriptors.length > 0);
  assert.ok(Array.isArray(person.photos) && person.photos.length === person.descriptors.length);
  assert.ok(person.image && fs.existsSync(new URL(`../${person.image}`, import.meta.url)), `Image principale absente : ${person.name}`);
  for (const descriptor of person.descriptors) {
    assert.equal(descriptor.length, 128);
    assert.ok(descriptor.every(Number.isFinite));
  }
  for (const photo of person.photos) {
    assert.ok(photo.descriptionUrl?.startsWith("https://commons.wikimedia.org/"));
    assert.ok(photo.license && photo.license !== "À documenter avant publication");
  }
}

console.log(`OK base : ${db.length} personnalité(s), ${db.reduce((n,p)=>n+p.descriptors.length,0)} portrait(s)`);
