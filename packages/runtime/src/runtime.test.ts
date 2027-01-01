import { afterEach, describe, expect, it, vi } from "vitest"
import {
  BlockchainType,
  createRuntimeConnector,
  createRuntimeController,
  type FxParamDefinitions,
} from "./index.js"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("runtime variations", () => {
  it("rerenders after parameter edits and produces a different URL for a new hash", () => {
    const navigations: string[] = []
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
    const iframe = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      contentWindow: {
        location: { replace: (url: string) => navigations.push(url) },
        postMessage: vi.fn(),
      },
    } as unknown as HTMLIFrameElement
    const definition: FxParamDefinitions = [
      {
        id: "density",
        type: "number",
        default: 1,
        value: 1,
        options: { min: 1, max: 10, step: 1 },
      },
    ]
    const connector = createRuntimeConnector({ resolveUri: uri => uri })
    const controller = createRuntimeController({
      state: {
        cid: "https://art.example/index.html",
        chain: BlockchainType.ETHEREUM,
        snippetVersion: "3.3.0",
        hash: "oo1111111111111111111111111111111111111111111111111",
        definition,
      },
      options: { connector },
    })

    controller.init(iframe)
    const initialUrl = controller.getUrl()
    controller.controls().update({ density: 7 }, definition, { forceRefresh: true })
    const parameterUrl = controller.getUrl()
    controller.runtime().updateState({
      hash: "oo2222222222222222222222222222222222222222222222222",
    })
    const newHashUrl = controller.getUrl()

    expect(parameterUrl).not.toBe(initialUrl)
    expect(parameterUrl).toContain("#0x")
    expect(newHashUrl).not.toBe(parameterUrl)
    expect(newHashUrl).toContain("oo222222")
    expect(navigations.at(-1)).toBe(newHashUrl)
  })

  it("accepts messages only from the artwork window", () => {
    const listeners = new Map<string, (event: unknown) => void>()
    vi.stubGlobal("window", {
      addEventListener: (type: string, listener: (event: unknown) => void) =>
        listeners.set(type, listener),
      removeEventListener: vi.fn(),
    })
    const contentWindow = { location: { replace: vi.fn() }, postMessage: vi.fn() }
    const controller = createRuntimeController({
      state: {
        cid: "https://art.example/index.html",
        chain: BlockchainType.ETHEREUM,
        snippetVersion: "3.3.0",
        hash: "ooGENUINE",
      },
      options: { connector: createRuntimeConnector({ resolveUri: uri => uri }) },
    })
    controller.init({
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      contentWindow,
    } as unknown as HTMLIFrameElement)
    const post = (source: unknown, data: unknown) => listeners.get("message")?.({ source, data })
    const hash = () => controller.runtime().state().hash

    for (const source of [null, {}]) {
      post(source, { id: "fxhash_getHash", data: "ooFORGED" })
      post(source, { id: "fxhash_getInfo", data: { hash: "ooFORGED", params: {} } })
    }
    expect(hash()).toBe("ooGENUINE")

    for (const data of [
      null,
      undefined,
      "text",
      { id: "fxhash_getInfo" },
      { id: "fxhash_getInfo", data: {} },
      { id: "fxhash_emit:params:update", data: null },
      { id: "fxhash_getHash", data: { toString: "x" } },
    ]) {
      expect(() => post(contentWindow, data)).not.toThrow()
    }
    expect(hash()).toBe("ooGENUINE")

    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    const loop: Record<string, unknown> = {}
    loop.self = loop
    const number = { id: "n", type: "number", name: "n", options: {} }
    for (const [index, params] of [
      { definitions: "x", values: {} },
      { definitions: {}, values: {} },
      { definitions: [null], values: {} },
      { definitions: [{ id: "n", type: "unknown" }], values: { n: 1 } },
      { definitions: [{ id: "n", type: "toString" }], values: { n: 1 } },
      { definitions: [number], values: "x" },
      { definitions: [number], values: loop },
      { definitions: [number], values: { n: {} } },
      { definitions: null, values: { n: 1n } },
    ].entries()) {
      for (const id of ["fxhash_getParams", "fxhash_getInfo"]) {
        const data = id === "fxhash_getInfo" ? { hash: "ooX", params } : params
        expect(() => post(contentWindow, { id, data })).not.toThrow()
      }
      post(contentWindow, { id: "fxhash_emit:params:update", data: { params: { unknown: 1 } } })
      // A genuine message must still work after each bad one.
      post(contentWindow, { id: "fxhash_getHash", data: `ooARTWORK${index}` })
      expect(hash()).toBe(`ooARTWORK${index}`)
    }
    // Bad definitions are ignored up front rather than failing halfway.
    errors.mockClear()
    for (const definitions of ["x", {}, [null], [{ id: "n", type: "unknown" }]]) {
      post(contentWindow, { id: "fxhash_getParams", data: { definitions, values: {} } })
    }
    for (const bad of [{ hash: { a: 1 } }, { hash: "ooBAD", minter: 5 }]) {
      const before = hash()
      post(contentWindow, { id: "fxhash_getInfo", data: { ...bad, params: {} } })
      expect(hash()).toBe(before)
    }
    expect(errors).not.toHaveBeenCalled()

    // An update that cannot be applied leaves the state as it was.
    const state = controller.runtime().state()
    const definition = controller.runtime().definition()
    expect(() =>
      controller.runtime().update({
        state: { params: { n: 1 } },
        definition: { params: [{ id: "n", type: "unknown" }] as never },
      }),
    ).toThrow()
    expect(controller.runtime().state()).toBe(state)
    expect(controller.runtime().definition()).toBe(definition)

    post(contentWindow, {
      id: "fxhash_getInfo",
      data: {
        version: "3.3.0",
        hash: "ooINFO",
        params: { definitions: [number], values: { n: 2 } },
      },
    })
    expect(hash()).toBe("ooINFO")
    expect(controller.controls().state().params.values).toEqual({ n: 2 })
  })
})
