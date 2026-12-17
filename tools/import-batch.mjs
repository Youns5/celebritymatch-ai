import { spawn } from "node:child_process";

const categories = (process.env.IMPORT_CATEGORIES ||
  "Living_people,Actors,Actresses,Singers,Musicians,Sportspeople,Footballers,Politicians,Scientists,Artists,Entrepreneurs,Writers")
  .split(",").map(value => value.trim()).filter(Boolean);
const limit = process.env.IMPORT_LIMIT || "20";

for (const category of categories) {
  console.log(`\n=== Batch: ${category} ===`);
  await new Promise(resolve => {
    const child = spawn(process.execPath, ["tools/import-wikidata.mjs"], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        WIKIDATA_SPARQL_URL: "off",
        WIKIDATA_CATEGORY: category,
        IMPORT_LIMIT: limit,
        IMPORT_OFFSET: process.env.IMPORT_OFFSET || "0",
        IMPORT_PORTRAITS: process.env.IMPORT_PORTRAITS || "0",
      },
      stdio: "inherit",
    });
    child.on("exit", resolve);
  });
  await new Promise(resolve => setTimeout(resolve, 6000));
}
