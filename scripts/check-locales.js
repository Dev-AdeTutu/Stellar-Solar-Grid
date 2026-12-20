// Fails if any locale file is missing keys present in en.json.
const fs = require("fs");
const path = require("path");
const dir = path.join(__dirname, "..", "frontend", "src", "locales");
const base = Object.keys(require(path.join(dir, "en.json")));
let failed = false;
for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "en.json")) {
  const keys = new Set(Object.keys(require(path.join(dir, file))));
  const missing = base.filter((k) => !keys.has(k));
  if (missing.length) {
    failed = true;
    console.error(`${file} missing keys: ${missing.join(", ")}`);
  } else console.log(`${file}: OK`);
}
process.exit(failed ? 1 : 0);
