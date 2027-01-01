import { createHash } from "node:crypto"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { extractCar, writeArtifactFile, writeExtractedCar } from "./car.js"

function base32(bytes: Uint8Array): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567"
  let bits = 0
  let accumulator = 0
  let output = "b"
  for (const byte of bytes) {
    accumulator = (accumulator << 8) | byte
    bits += 8
    while (bits >= 5) {
      bits -= 5
      output += alphabet[(accumulator >> bits) & 31]
    }
  }
  if (bits > 0) output += alphabet[(accumulator << (5 - bits)) & 31]
  return output
}

function rawCar(content: Uint8Array): { car: Uint8Array; cid: string } {
  const digest = createHash("sha256").update(content).digest()
  const cidBytes = Uint8Array.from([1, 0x55, 0x12, 0x20, ...digest])
  const frameLength = cidBytes.length + content.length
  const car = Uint8Array.from([1, 0, frameLength, ...cidBytes, ...content])
  return { car, cid: base32(cidBytes) }
}

describe("CAR verification", () => {
  it("verifies a raw block and exposes it as index.html", () => {
    const fixture = rawCar(new TextEncoder().encode("<!doctype html><h1>offline</h1>"))
    const result = extractCar(fixture.car, fixture.cid)
    expect(result.blocks).toBe(1)
    expect(new TextDecoder().decode(result.files.get("index.html"))).toContain("offline")
  })

  it("rejects bytes that do not match the CID multihash", () => {
    const fixture = rawCar(new TextEncoder().encode("correct"))
    fixture.car[fixture.car.length - 1] = fixture.car[fixture.car.length - 1]! ^ 1
    expect(() => extractCar(fixture.car, fixture.cid)).toThrow("hash mismatch")
  })
})

describe("writing artwork files", () => {
  it.each(["../outside", "a/../../outside", "..\\outside", "/../outside", "..", "."])(
    "refuses %s",
    async path => {
      const parent = await mkdtemp(join(tmpdir(), "whitehash-write-test-"))
      try {
        const folder = join(parent, "artifact")
        const content = new Uint8Array([1])
        await expect(writeArtifactFile(folder, path, content)).rejects.toThrow(
          "Unsafe archive path",
        )
        await expect(
          writeExtractedCar({ files: new Map([[path, content]]), blocks: 1 }, folder),
        ).rejects.toThrow("Unsafe archive path")
        expect(await readdir(parent)).toEqual([])
      } finally {
        await rm(parent, { recursive: true, force: true })
      }
    },
  )

  it("keeps absolute paths and folders inside the artwork folder", async () => {
    const folder = await mkdtemp(join(tmpdir(), "whitehash-write-test-"))
    try {
      await writeArtifactFile(folder, "/etc/file", new Uint8Array([1]))
      await writeArtifactFile(folder, "sub/", new Uint8Array([1]))
      expect((await readdir(folder, { recursive: true })).sort()).toEqual([
        "etc",
        "etc/file",
        "sub",
        "sub/index.html",
      ])
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })
})
