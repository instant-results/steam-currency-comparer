const fs = require("node:fs");
const path = require("node:path");

// Keep the original suite command while allowing each feature to run independently.
const directory = path.join(__dirname, "frontend");
const suites = fs.readdirSync(directory).filter(name => name.endsWith(".test.cjs")).sort();
if (!suites.length) throw new Error("No frontend test modules found");
for (const suite of suites) require(path.join(directory, suite));
