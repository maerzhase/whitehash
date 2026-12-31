// Installs the packed packages in an empty project, checks that every file named in
// `exports` was published, and imports every JavaScript entry point. Published packages
// support an older Node.js than the build tools do, so CI runs `pack` on the build
// version and `verify` on the oldest supported one.
import { execFileSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const tarballs = path.join(root, "node_modules", ".cache", "whitehash-packed")
const workspaces = ["packages", "apps"].flatMap(group =>
  readdirSync(path.join(root, group)).map(name => path.join(root, group, name)),
)
const published = workspaces
  .map(directory => ({
    directory,
    manifest: JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8")),
  }))
  .filter(({ manifest }) => !manifest.private)

const mode = process.argv[2]
if (mode === "pack") pack()
else if (mode === "verify") await verify()
else throw new Error("Usage: node scripts/check-packed.mjs <pack|verify>")

function tarball({ name, version }) {
  return path.join(tarballs, `${name.replace("@", "").replace("/", "-")}-${version}.tgz`)
}

function pack() {
  rmSync(tarballs, { recursive: true, force: true })
  mkdirSync(tarballs, { recursive: true })
  for (const { directory } of published) {
    execFileSync("pnpm", ["pack", "--pack-destination", tarballs], {
      cwd: directory,
      stdio: ["ignore", "ignore", "inherit"],
    })
  }
  console.log(`Packed ${published.length} packages`)
}

async function verify() {
  const project = mkdtempSync(path.join(tmpdir(), "whitehash-packed-"))
  try {
    const local = Object.fromEntries(
      published.map(({ manifest }) => [manifest.name, `file:${tarball(manifest)}`]),
    )
    // Optional peers are installed at the versions the workspace develops against.
    const peers = {}
    for (const { manifest } of published) {
      for (const name of Object.keys(manifest.peerDependencies ?? {})) {
        const version = manifest.devDependencies?.[name]
        if (version && !version.startsWith("workspace:")) peers[name] = version
      }
    }
    // Newer Puppeteer releases in the peer range need a newer Node.js than we support.
    peers["puppeteer-core"] = "24.43.1"
    writeFileSync(
      path.join(project, "package.json"),
      JSON.stringify({
        private: true,
        type: "module",
        dependencies: { ...peers, ...local },
        overrides: local,
      }),
    )
    execFileSync("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund"], {
      cwd: project,
      stdio: "inherit",
    })

    const require = createRequire(path.join(project, "index.js"))
    let checked = 0
    const failures = []
    const check = async (label, load) => {
      checked += 1
      try {
        await load()
      } catch (error) {
        failures.push(`${label}: ${error instanceof Error ? error.message : error}`)
      }
    }
    for (const { manifest } of published) {
      const installed = path.join(project, "node_modules", manifest.name)
      for (const [entry, target] of Object.entries(manifest.exports ?? {})) {
        const files = typeof target === "string" ? [target] : Object.values(target)
        for (const file of new Set(files)) {
          if (!file.includes("*") && !existsSync(path.join(installed, file))) {
            failures.push(`${manifest.name}: ${file} is missing from the package`)
          }
        }
        if (typeof target === "string" || !target.import?.endsWith(".js")) continue
        const name = path.posix.join(manifest.name, entry)
        const file = pathToFileURL(path.join(installed, target.import)).href
        await check(`import ${name}`, () => import(file))
        if (target.require) await check(`require ${name}`, () => require(name))
      }
      for (const bin of Object.values(manifest.bin ?? {})) {
        await check(`${manifest.name} --help`, () =>
          execFileSync(process.execPath, [path.join(installed, bin), "--help"], { stdio: "pipe" }),
        )
      }
    }
    if (failures.length > 0) throw new Error(`Packed packages failed:\n${failures.join("\n")}`)
    console.log(`Checked ${checked} entry points on Node.js ${process.version}`)
  } finally {
    rmSync(project, { recursive: true, force: true })
  }
}
