// The public site bridge is contract-first: docs/openapi/site-bridge.json must list
// exactly the implemented routes, methods, status codes, schemas and capabilities.
const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict");
const load = require("./lib/load-server-ts.cjs");
const root = path.resolve(__dirname, "..");
const spec = JSON.parse(fs.readFileSync(path.join(root, "docs/openapi/site-bridge.json"), "utf8"));
const base = path.join(root, "src/app/api/site");
const implemented = [], sources = {};
for (const file of fs.readdirSync(base, { recursive: true })) {
  if (path.basename(file) !== "route.ts") continue;
  const source = fs.readFileSync(path.join(base, file), "utf8");
  const route = "/api/site/" + path.dirname(file).split(path.sep).join("/").replace(/\[(\w+)\]/g, "{$1}");
  sources[route] = source;
  for (const [, method] of source.matchAll(/export (?:async )?function (GET|POST|PUT|PATCH|DELETE|OPTIONS)\b/g)) implemented.push(`${method} ${route}`);
}
const documented = Object.entries(spec.paths).flatMap(([route, item]) => Object.keys(item).map(method => `${method.toUpperCase()} ${route}`));
assert.ok(implemented.length > 0);
assert.deepEqual(documented.sort(), implemented.sort(), "routes/methods differ from docs/openapi/site-bridge.json");

// Every literal status in a route is documented for one of its methods.
for (const [route, source] of Object.entries(sources)) {
  const known = new Set(Object.values(spec.paths[route]).flatMap(operation => Object.keys(operation.responses)));
  const used = [...source.matchAll(/status:\s*(\d{3})|\},\s*(\d{3})\)|\?\s*(200)\s*:\s*(201)/g)].flatMap(match => match.slice(1).filter(Boolean));
  for (const status of used) assert.ok(known.has(status), `${route} returns undocumented HTTP ${status}`);
  // "security: bearer only" in the contract requires the token guard in code.
  for (const [method, operation] of Object.entries(spec.paths[route]))
    if (operation.security.every(rule => rule.bridgeToken)) assert.match(source, /if ?\(!hasSiteBridgeToken\(request\)/, `${method} ${route} must reject a missing bridge token`);
}

const status = spec.components.schemas.Status.properties;
const code = sources["/api/site/status"];
const list = /capabilities:\[([^\]]+)\]/.exec(code)[1].match(/[^',]+/g);
assert.deepEqual([...status.capabilities.items.enum].sort(), list.sort(), "capabilities differ");
for (const [name, schema] of Object.entries(status.schemas.properties)) assert.ok(code.includes(`${name}:'${schema.const}'`), `status schema ${name}`);

const contract = load("src/lib/applicationContract.ts").exports;
const input = spec.components.schemas.ApplicationInput;
assert.deepEqual(input.properties.className.enum, [...contract.classes]);
const valid = { characterName: "Sebas", realm: "Terokkar", faction: "Alliance", className: "Druid", discord: "sebas", availability: "Увечері після 19:00", sourceCreator: "Лігво Друїда", sourcePlatform: "Twitch", consent: true };
assert.equal(contract.validateApplication(valid), null);
for (const field of input.required) { const body = { ...valid }; delete body[field]; assert.ok(contract.validateApplication(body), `${field} must be required`); }
for (const [field, rule] of Object.entries(input.properties)) if (rule.maxLength) assert.ok(contract.validateApplication({ ...valid, [field]: "а".repeat(rule.maxLength + 1) }), `${field} limit`);
console.log(`[check-openapi] OK — ${documented.length} bridge operations match code, statuses, guards, capabilities and application limits`);
