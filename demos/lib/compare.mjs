import fs from "node:fs";

function fail(message) {
  console.error(message);
  process.exit(1);
}

function match(expected, actual, trail) {
  if (expected === null || typeof expected !== "object") {
    if (expected !== actual) {
      fail(`Assertion failed at ${trail}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
    return;
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length < expected.length) {
      fail(`Assertion failed at ${trail}: expected array ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
    expected.forEach((item, index) => match(item, actual[index], `${trail}[${index}]`));
    return;
  }
  if (!actual || typeof actual !== "object") {
    fail(`Assertion failed at ${trail}: expected object, got ${JSON.stringify(actual)}`);
  }
  for (const [key, value] of Object.entries(expected)) {
    match(value, actual[key], trail ? `${trail}.${key}` : key);
  }
}

const expectedPath = process.argv[2];
const actualPath = process.argv[3];
if (!expectedPath || !actualPath) {
  fail("Usage: node compare.mjs expected/summary.json actual-summary.json");
}

const expected = JSON.parse(fs.readFileSync(expectedPath, "utf8"));
const actual = JSON.parse(fs.readFileSync(actualPath, "utf8"));
match(expected, actual, "");
console.log(`Assertions matched ${expectedPath}`);
