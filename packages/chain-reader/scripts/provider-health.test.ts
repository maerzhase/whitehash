import { afterEach, describe, expect, it, vi } from "vitest"
import {
  BotChallengeError,
  cspBlocksScripts,
  failureKey,
  type Probe,
  type ProbeResult,
  renderReport,
  request,
  runProbe,
} from "./provider-health.js"
import { describeError } from "./snapshot.js"

const probe = (run: Probe["run"]): Probe => ({ id: "rpc:a", subject: "a", role: "RPC", run })
const failed = (id: string, detail = "HTTP 500"): ProbeResult => ({
  id,
  subject: id,
  role: "RPC",
  status: "failed",
  detail,
})

afterEach(() => vi.unstubAllGlobals())

describe("runProbe", () => {
  it("does not report a blip that a retry clears", async () => {
    const run = vi.fn().mockRejectedValueOnce(new Error("HTTP 502")).mockResolvedValue(undefined)
    expect((await runProbe(probe(run), [0, 0])).status).toBe("ok")
  })

  it("reports a provider that keeps failing, with the reason", async () => {
    const run = vi.fn().mockRejectedValue(new Error("HTTP 525"))
    expect(await runProbe(probe(run), [0, 0])).toMatchObject({
      status: "failed",
      detail: "HTTP 525",
    })
    expect(run).toHaveBeenCalledTimes(3)
  })

  it("does not call a bot challenge an outage", async () => {
    const run = vi.fn().mockRejectedValue(new BotChallengeError("challenge"))
    expect((await runProbe(probe(run), [0, 0])).status).toBe("unknown")
    expect(run).toHaveBeenCalledOnce()
  })
})

describe("describeError", () => {
  it("keeps a provider's reason but drops an HTML error page", () => {
    const refused = (details: string) =>
      describeError(Object.assign(new Error("long"), { status: 403, details }))
    expect(refused("Archive requests require a token")).toBe(
      "HTTP 403: Archive requests require a token",
    )
    expect(refused('"<!DOCTYPE html><html>"')).toBe("HTTP 403")
  })
})

describe("request", () => {
  it("separates a bot challenge from a plain refusal", async () => {
    const respond = (headers: Record<string, string>) =>
      vi.stubGlobal("fetch", async () => new Response("", { status: 403, headers }))
    respond({ "cf-mitigated": "challenge" })
    await expect(request("https://a.example")).rejects.toBeInstanceOf(BotChallengeError)
    respond({})
    await expect(request("https://a.example")).rejects.toThrow("HTTP 403")
  })
})

describe("cspBlocksScripts", () => {
  it.each([
    [null, false],
    ["frame-ancestors *", false],
    ["script-src 'self' 'unsafe-inline'", false],
    ["default-src 'none'", true],
    ["sandbox allow-forms", true],
    ["frame-ancestors *, script-src 'none'", true],
  ])("%s → %s", (csp, blocked) => {
    expect(cspBlocksScripts(csp)).toBe(blocked)
  })
})

describe("reporting", () => {
  it("keys an outage by what fails, not by order or message", () => {
    expect(failureKey([failed("b", "x"), failed("a")])).toBe(failureKey([failed("a"), failed("b")]))
    expect(failureKey([{ ...failed("a"), status: "unknown" }])).toBe("")
  })

  it("names the provider and neutralizes markup from its response", () => {
    const report = renderReport([failed("rpc.example", "`@someone` |\n# heading")])
    expect(report).toContain("| `rpc.example` | RPC | `'@someone' ' # heading` |")
  })
})
