/**
 * Vendored from fxhash.xyz under the MIT License.
 * Copyright (c) fxhash contributors.
 * Source: https://github.com/fxhash/fxhash.xyz
 */
import { jsonStringifyBigint, serializeParamsOrNull, sumBytesParams } from "./params/index.js"
import { BlockchainType } from "./shared.js"
import type { DeepPartial } from "./vendor/index.js"
import { cloneDeep } from "./vendor/object.js"
import { type IRuntimeContext, RuntimeContextEventEmitter } from "./interfaces.js"
import type {
  RuntimeDefinition,
  RuntimeDetails,
  RuntimeOutput,
  RuntimeState,
  RuntimeWholeState,
} from "./types.js"
import {
  enhanceRuntimeDefinition,
  hashRuntimeHardState,
  hashRuntimeState,
  mergeWithKeepingUint8ArrayType,
  quickHash,
} from "./utils.js"

const DEFAULT_RUNTIME_STATE: RuntimeState = Object.freeze({
  hash: "",
  minter: "",
  iteration: "1",
  params: {},
  chain: BlockchainType.ETHEREUM,
})

const DEFAULT_RUNTIME_DEFINITION: RuntimeDefinition = Object.freeze({
  params: null,
  version: null,
  features: null,
})

const DEFAULT_RUNTIME_DETAILS: RuntimeDetails = Object.freeze({
  params: {
    inputBytes: null,
    bytesSize: 0,
  },
  stateHash: {
    soft: "",
    hard: "",
  },
  definitionHash: {
    params: "",
  },
})

const DEFAULT_RUNTIME_OUTPUT: RuntimeOutput = Object.freeze({
  features: null,
})

export interface RuntimeParams {
  state?: Partial<RuntimeState>
  definition?: Partial<RuntimeDefinition>
}

export function runtimeContext(initial: RuntimeParams): IRuntimeContext {
  const emitter = new RuntimeContextEventEmitter()

  let _runtime: RuntimeWholeState = {
    state: {
      ...DEFAULT_RUNTIME_STATE,
      ...initial?.state,
    },
    definition: {
      ...DEFAULT_RUNTIME_DEFINITION,
      ...initial?.definition,
    },
    details: DEFAULT_RUNTIME_DETAILS,
    output: DEFAULT_RUNTIME_OUTPUT,
  }

  _runtime.definition = enhanceRuntimeDefinition(_runtime)
  _runtime.details = getDetails(_runtime)

  function getDetails(runtime: RuntimeWholeState) {
    return {
      params: {
        inputBytes: serializeParamsOrNull(
          runtime.state.params || {},
          runtime.definition.params || [],
        ),
        bytesSize: sumBytesParams(runtime.definition.params || []),
      },
      stateHash: {
        soft: hashRuntimeState(runtime.state),
        hard: hashRuntimeHardState(runtime.state, runtime.definition.params),
      },
      definitionHash: {
        params: quickHash(jsonStringifyBigint(runtime.definition.params)),
      },
    }
  }

  // Details are derived first, so invalid data throws without being kept.
  function commit(next: RuntimeWholeState) {
    _runtime = { ...next, details: getDetails(next) }
    emitter.emit("context-changed", _runtime)
    return _runtime
  }

  return {
    state: () => _runtime.state,
    updateState: (newState: Partial<RuntimeState>) => {
      const state = mergeWithKeepingUint8ArrayType(cloneDeep(_runtime.state), newState)
      return commit({ ..._runtime, state })
    },
    definition: () => _runtime.definition,
    updateDefinition: (newDefinition: Partial<RuntimeDefinition>) => {
      const definition = mergeWithKeepingUint8ArrayType(
        cloneDeep(_runtime.definition),
        newDefinition,
      )
      return commit({
        ..._runtime,
        definition: enhanceRuntimeDefinition({ ..._runtime, definition }),
      })
    },
    output: () => _runtime.output,
    updateOutput: (newOutput: Partial<RuntimeOutput>) => {
      _runtime.output = mergeWithKeepingUint8ArrayType(cloneDeep(_runtime.output), newOutput)
      emitter.emit("context-changed", _runtime)
      return _runtime
    },
    whole: () => _runtime,
    update: (data: DeepPartial<RuntimeWholeState>) => {
      const next = mergeWithKeepingUint8ArrayType(cloneDeep(_runtime), data)
      return commit({ ...next, definition: enhanceRuntimeDefinition(next) })
    },
    details: () => _runtime.details,
    emitter,
  }
}
