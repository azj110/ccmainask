#!/usr/bin/env node
import {
  readFileSync,
  writeFileSync,
  readdirSync,
  mkdirSync,
  cpSync,
  mkdtempSync,
  rmSync,
  statSync,
} from "node:fs";
import { join, resolve, relative, dirname, extname } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";

const root = resolve(import.meta.dirname, "../..");
const output = resolve(process.argv[2] ?? "");
if (!process.argv[2] || output.startsWith(`${root}/`) || output === root)
  throw Error("Output directory must be outside source tree");
const web = join(root, "apps/web/dist");
// Windows: npm is npm.cmd, which Node only runs through a shell; Python is "python".
const windows = process.platform === "win32";
const shell = { shell: windows };
const python = windows ? "python" : "python3";
execFileSync(
  "npm",
  ["--workspace", "apps/web", "run", "build", "--", "--base=/uat/"],
  {
    cwd: root,
    env: { ...process.env, VITE_RUNTIME_PROFILE: "nonclinical" },
    stdio: "inherit",
    ...shell,
  },
);
const manifest = {};
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};
let total = 0;
function visit(dir) {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    if (item.isSymbolicLink() || (!item.isFile() && !item.isDirectory()))
      throw Error("Asset symlink/special file forbidden");
    const file = join(dir, item.name);
    if (item.isDirectory()) {
      visit(file);
      continue;
    }
    const path = `/${relative(web, file).split("\\").join("/")}`;
    const mime =
      path === "/octa/chart.LICENSE.txt"
        ? "text/plain; charset=utf-8"
        : types[extname(path)];
    if (
      !/^\/[A-Za-z0-9_./-]+$/.test(path) ||
      path.includes("//") ||
      path.split("/").some((part) => part.startsWith(".")) ||
      !mime
    )
      throw Error(`Forbidden asset: ${path}`);
    const bytes = readFileSync(file);
    total += bytes.length;
    if (bytes.length > 1024 * 1024 || total > 5 * 1024 * 1024)
      throw Error("Asset size limit exceeded");
    manifest[path] = {
      body: bytes.toString("base64"),
      sha256: createHash("sha256").update(bytes).digest("hex"),
      size: bytes.length,
      mime,
    };
  }
}
visit(web);
if (
  !manifest["/index.html"] ||
  !Buffer.from(manifest["/index.html"].body, "base64")
    .toString()
    .includes("/uat/")
)
  throw Error("Build with VITE_RUNTIME_PROFILE=nonclinical and --base=/uat/");
const packages = [
  "apps/api",
  "packages/runtime",
  "packages/auth",
  "packages/contracts",
  "packages/data",
  "packages/governance",
  "packages/rules",
];
for (const p of packages)
  if (!statSync(join(root, p, "dist")).isDirectory())
    throw Error(`Missing compiled ${p}`);
const stage = mkdtempSync(join(tmpdir(), "aster-rest-zip-"));
try {
  for (const p of [
    "package.json",
    "package-lock.json",
    ...packages.map((x) => `${x}/package.json`),
    "apps/web/package.json",
    "infra/cdk/package.json",
  ]) {
    mkdirSync(dirname(join(stage, p)), { recursive: true });
    cpSync(join(root, p), join(stage, p));
  }
  execFileSync(
    "npm",
    [
      "ci",
      "--workspace",
      "apps/api",
      "--omit=dev",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
    ],
    { cwd: stage, stdio: "inherit", ...shell },
  );
  for (const p of packages) {
    cpSync(join(root, p, "dist"), join(stage, p, "dist"), { recursive: true });
    const installed = join(stage, "node_modules", "@aster", p.split("/")[1]);
    rmSync(installed, { force: true, recursive: true });
    cpSync(join(stage, p), installed, { recursive: true });
  }
  writeFileSync(
    join(stage, "apps/api/dist/web-assets.json"),
    JSON.stringify(manifest),
  );
  mkdirSync(output, { recursive: true });
  const zip = join(output, "aster-rest-uat.zip");
  execFileSync(
    python,
    [
      "-c",
      `import pathlib,sys,zipfile\nroot=pathlib.Path(sys.argv[1]); out=pathlib.Path(sys.argv[2]); size=0\nwith zipfile.ZipFile(out,'w',zipfile.ZIP_DEFLATED,compresslevel=9) as z:\n for p in sorted(root.rglob('*')):\n  if p.is_symlink(): continue\n  if p.is_file():\n   size+=p.stat().st_size\n   if size>250*1024*1024: raise ValueError('Lambda unzipped size limit')\n   info=zipfile.ZipInfo(p.relative_to(root).as_posix(),(2020,1,1,0,0,0)); info.compress_type=zipfile.ZIP_DEFLATED\n   z.writestr(info,p.read_bytes())\n`,
      stage,
      zip,
    ],
    { stdio: "inherit" },
  );
  const sha = createHash("sha256").update(readFileSync(zip)).digest("hex");
  writeFileSync(
    join(output, "aster-rest-uat.manifest.json"),
    JSON.stringify(
      {
        zipSha256: sha,
        zipBytes: statSync(zip).size,
        assetCount: Object.keys(manifest).length,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(`ZIP ${zip}: ${sha}`);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
