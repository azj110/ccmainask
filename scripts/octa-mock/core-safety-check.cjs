const fs = require("node:fs"),
  vm = require("node:vm"),
  assert = require("node:assert/strict"),
  path = require("node:path");
const src = fs.readFileSync(
  path.resolve(__dirname, "../../apps/web/public/octa/octa-app.js"),
  "utf8",
);
new vm.Script(src);
const helper = src.slice(
  src.indexOf("function octaText"),
  src.indexOf("function octaClearViews"),
);
const table = src.slice(
  src.indexOf("const tableHTML"),
  src.indexOf("const ageBucketOf"),
);
const ctx = vm.createContext({});
vm.runInContext(
  helper +
    "\n" +
    table +
    "\nglobalThis.check={octaText,octaArg,mono,tableHTML};",
  ctx,
);
const { octaText, octaArg, mono, tableHTML } = ctx.check;
const decode = (s) =>
  s.replace(
    /&(?:amp|lt|gt|quot|#39);/g,
    (c) =>
      ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" })[
        c
      ],
  );
for (const value of [
  "O'Brien",
  "a\\b",
  "x');globalThis.pwned=true;//",
  '"><img src=x onerror=alert(1)>',
  "A & B",
  "line\nnext",
  "null clinic",
  "</script>",
]) {
  assert.equal(
    vm.runInNewContext("'" + decode(octaArg(value)) + "'"),
    value,
    "handler round trip",
  );
  assert.equal(decode(octaText(value)), value, "text round trip");
  const html = tableHTML(["Patient"], [[value, mono(value)]]);
  assert(!html.includes("<img"));
  assert(html.includes('<span class="mono">'));
  assert(html.includes(octaText(value)));
}
assert(!src.includes("getElementById('persona-unit').classList"));
assert(src.includes("if(generation!==octaRenderGeneration)return;"));
assert(src.includes("++octaRenderGeneration;octaClearViews();"));
console.log(
  "PASS: syntax, hostile text/handler round trips, escaped table cells, retained mono markup, persona guards, stale-generation checks",
);
