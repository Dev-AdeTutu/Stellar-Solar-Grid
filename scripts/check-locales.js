// Fails if any locale file is missing (nested) keys present in en.json.
const fs = require("fs");
const path = require("path");
const dir = path.join(__dirname, "..", "frontend", "src", "locales");
const flatten = (o, p = "") =>
  Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? flatten(v, `${p}${k}.`) : [`${p}${k}`]));
const base = flatten(require(path.join(dir, "en.json")));
// Locales that must have 100% key coverage (#1414). Others fall back to English at runtime.
const required = (process.env.REQUIRED_LOCALES || "fr,pt,sw").split(",");
let failed = false;
for (const code of required) {
  const file = path.join(dir, `${code}.json`);
  if (!fs.existsSync(file)) {
    failed = true;
    console.error(`${code}.json not found`);
    continue;
  }
  const keys = new Set(flatten(require(file)));
  const missing = base.filter((k) => !keys.has(k));
  if (missing.length) {
    failed = true;
    console.error(`${code}.json missing ${missing.length} keys: ${missing.join(", ")}`);
  } else console.log(`${code}.json: OK (${base.length} keys)`);
}
process.exit(failed ? 1 : 0);
