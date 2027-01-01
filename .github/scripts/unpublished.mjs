// Prints `publish=true` when a public package's current version is not on npm.
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"

const registry = "https://registry.npmjs.org"
const pending = []
for (const group of ["packages", "apps"]) {
  for (const directory of readdirSync(group)) {
    const manifest = JSON.parse(readFileSync(path.join(group, directory, "package.json"), "utf8"))
    if (manifest.private) continue
    const response = await fetch(
      `${registry}/${manifest.name.replace("/", "%2F")}/${manifest.version}`,
    )
    if (response.status === 404) pending.push(`${manifest.name}@${manifest.version}`)
    // Stop on an outage rather than silently skipping a release.
    else if (!response.ok)
      throw new Error(`npm returned HTTP ${response.status} for ${manifest.name}`)
  }
}
console.error(
  pending.length > 0 ? `Not on npm yet: ${pending.join(", ")}` : "Everything is published",
)
console.log(`publish=${pending.length > 0}`)
