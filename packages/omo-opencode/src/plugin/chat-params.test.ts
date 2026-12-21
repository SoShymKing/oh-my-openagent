import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { OhMyOpenCodeConfigSchema } from "../config"
import { createChatParamsHandler, type ChatParamsOutput } from "./chat-params"
import * as dataPathModule from "../shared/data-path"
import * as sharedModule from "../shared"
import {
  clearSessionPromptParams,
  getSessionPromptParams,
  setSessionPromptParams,
} from "../shared/session-prompt-params-state"

describe("createChatParamsHandler", () => {
  let tempCacheRoot = ""
  let getCacheDirSpy: ReturnType<typeof spyOn>

  beforeEach(() => {
    tempCacheRoot = mkdtempSync(join(tmpdir(), "chat-params-cache-"))
    getCacheDirSpy = spyOn(dataPathModule, "getOmoOpenCodeCacheDir").mockReturnValue(
      join(tempCacheRoot, "oh-my-opencode"),
    )
    sharedModule.writeProviderModelsCache({ connected: [], models: {} })
  })

  afterEach(() => {
    clearSessionPromptParams("ses_chat_params")
    clearSessionPromptParams("ses_chat_params_temperature")
    sharedModule.writeProviderModelsCache({ connected: [], models: {} })
    getCacheDirSpy?.mockRestore()
    if (tempCacheRoot) {
      rmSync(tempCacheRoot, { recursive: true, force: true })
    }
  })

  test("applies stored prompt params for the session", async () => {
    //#given
    sharedModule.writeProviderModelsCache({
      connected: ["openai"],
      models: {
        openai: [
          {
            id: "gpt-5.4",
            name: "GPT-5.4",
            temperature: true,
            reasoning: true,
            variants: {
              low: {},
              high: {},
            },
            limit: { output: 128_000 },
          },
        ],
      },
    })

    setSessionPromptParams("ses_chat_params_temperature", {
      temperature: 0.4,
      topP: 0.7,
      maxOutputTokens: 4096,
      options: {
        reasoningEffort: "high",
        thinking: { type: "disabled" },
      },
    })

    const handler = createChatParamsHandler()

    const input = {
      sessionID: "ses_chat_params_temperature",
      agent: { name: "oracle" },
      model: { providerID: "openai", modelID: "gpt-5.4" },
      provider: { id: "openai" },
      message: Object.freeze({}),
    }

    const output: ChatParamsOutput = {
      temperature: 0.1,
      topP: 1,
      topK: 1,
      options: { existing: true },
    }

    //#when
    await handler(input, output)

    //#then
    expect(output).toEqual({
      temperature: 0.4,
      topP: 0.7,
      topK: 1,
      maxOutputTokens: 4096,
      options: {
        existing: true,
        reasoningEffort: "high",
        thinking: { type: "disabled" },
      },
    })
    expect(getSessionPromptParams("ses_chat_params_temperature")).toEqual({
      temperature: 0.4,
      topP: 0.7,
      maxOutputTokens: 4096,
      options: {
        reasoningEffort: "high",
        thinking: { type: "disabled" },
      },
    })
  })

  test("keeps stored reasoning effort over a conflicting configured preset with frozen input", async () => {
    //#given
    sharedModule.writeProviderModelsCache({
      connected: ["openai"],
      models: {
        openai: [
          {
            id: "gpt-5.4",
            name: "GPT-5.4",
            reasoning: true,
            variants: {
              low: {},
              high: {},
            },
          },
        ],
      },
    })
    setSessionPromptParams("ses_chat_params", {
      options: { reasoningEffort: "low" },
    })
    const handler = createChatParamsHandler({
      pluginConfig: OhMyOpenCodeConfigSchema.parse({
        agents: { oracle: { reasoning: "high" } },
      }),
    })
    const input = {
      sessionID: "ses_chat_params",
      agent: { name: "oracle" },
      model: {
        providerID: "openai",
        modelID: "gpt-5.4",
        variants: {
          high: { reasoningEffort: "high", qaPreset: true },
        },
      },
      provider: { id: "openai" },
      message: Object.freeze({}),
    }
    const output: ChatParamsOutput = { options: {} }

    //#when
    await handler(input, output)

    //#then
    expect(output.options).toEqual({ reasoningEffort: "low", qaPreset: true })
  })

  test("drops gpt-5.4 temperature and clamps maxOutputTokens from bundled model capabilities", async () => {
    //#given: the cap comes from the bundled catalog, so a models.dev refresh that moves it keeps this test true (#10283)
    const requestedMaxOutputTokens = 200_000
    const bundled = sharedModule.getModelCapabilities({ providerID: "openai", modelID: "gpt-5.4" })
    expect(bundled.supportsTemperature).toBe(false)
    expect(bundled.maxOutputTokens).toBeLessThan(requestedMaxOutputTokens)
    setSessionPromptParams("ses_chat_params_temperature", {
      temperature: 0.7,
      maxOutputTokens: requestedMaxOutputTokens,
    })

    const handler = createChatParamsHandler()

    const input = {
      sessionID: "ses_chat_params_temperature",
      agent: { name: "oracle" },
      model: { providerID: "openai", modelID: "gpt-5.4" },
      provider: { id: "openai" },
      message: {},
    }

    const output: ChatParamsOutput = {
      temperature: 0.1,
      topP: 1,
      topK: 1,
      options: {},
    }

    //#when
    await handler(input, output)

    //#then
    expect(output).toEqual({
      topP: 1,
      topK: 1,
      maxOutputTokens: bundled.maxOutputTokens,
      options: {},
    })
  })

  test("drops unsupported reasoning settings from bundled model capabilities", async () => {
    //#given
    setSessionPromptParams("ses_chat_params", {
      temperature: 0.4,
      options: {
        reasoningEffort: "high",
        thinking: { type: "enabled", budgetTokens: 4096 },
      },
    })

    const handler = createChatParamsHandler()

    const input = {
      sessionID: "ses_chat_params",
      agent: { name: "oracle" },
      model: { providerID: "openai", modelID: "gpt-4.1" },
      provider: { id: "openai" },
      message: {},
    }

    const output = {
      temperature: 0.1,
      topP: 1,
      topK: 1,
      options: {},
    }

    //#when
    await handler(input, output)

    //#then
    expect(output).toEqual({
      temperature: 0.4,
      topP: 1,
      topK: 1,
      options: {},
    })
  })

  test("falls back to default maxOutputTokens when stored and compatibility tokens are non-positive", async () => {
    //#given
    const logSpy = spyOn(sharedModule, "log").mockImplementation(() => undefined)
    setSessionPromptParams("ses_chat_params", {
      maxOutputTokens: 0,
    })

    const handler = createChatParamsHandler()

    const input = {
      sessionID: "ses_chat_params",
      agent: { name: "oracle" },
      model: { providerID: "custom-provider", modelID: "custom-model" },
      provider: { id: "custom-provider" },
      message: {},
    }

    const output: ChatParamsOutput = {
      topP: 1,
      topK: 1,
      maxOutputTokens: 0,
      options: {},
    }

    //#when
    await handler(input, output)

    //#then
    expect(output.maxOutputTokens).toBe(4096)
    expect(logSpy).toHaveBeenCalledWith("[plugin] maxOutputTokens=0 is non-positive; using safe fallback 4096")

    logSpy.mockRestore()
  })

  test("uses safe fallback instead of model max when stored maxOutputTokens is non-positive", async () => {
    //#given
    setSessionPromptParams("ses_chat_params", {
      maxOutputTokens: -1,
    })

    const handler = createChatParamsHandler()

    const input = {
      sessionID: "ses_chat_params",
      agent: { name: "oracle" },
      model: { providerID: "openai", modelID: "gpt-5.4" },
      provider: { id: "openai" },
      message: {},
    }

    const output: ChatParamsOutput = {
      topP: 1,
      topK: 1,
      maxOutputTokens: -1,
      options: {},
    }

    //#when
    await handler(input, output)

    //#then
    expect(output.maxOutputTokens).toBe(4096)
  })

  test.each([
    ["legacy", Object.freeze({ variant: "high" }), { variant: "high" }],
    ["SDK", Object.freeze({ model: Object.freeze({ variant: "high" }) }), { model: { variant: "high" } }],
  ] as const)("preserves expanded options for a frozen %s explicit variant", async (_shape, message, expectedMessage) => {
    //#given
    const handler = createChatParamsHandler({
      pluginConfig: OhMyOpenCodeConfigSchema.parse({
        agents: { oracle: { reasoning: "low" } },
      }),
    })
    const input = {
      sessionID: "ses_chat_params_frozen_explicit_variant",
      agent: { name: "oracle" },
      model: {
        providerID: "openai",
        modelID: "gpt-5.4",
        variants: { low: { reasoningEffort: "low", qaPreset: false } },
      },
      provider: { id: "openai" },
      message,
    }
    const output: ChatParamsOutput = {
      options: { reasoningEffort: "high", qaPreset: true },
    }

    //#when
    await handler(input, output)

    //#then
    expect(input.message).toBe(message)
    expect(input.message).toEqual(expectedMessage)
    expect(output.options).toEqual({ reasoningEffort: "high", qaPreset: true })
  })

  test.each([
    // case, model, live preset, expanded effort, stored override, expected effort
    ["keeps a matching expansion without an effort ladder", "gpt-fake", { reasoningEffort: "low" }, "low", undefined, "low"],
    ["uses the preset value, not its name", "gpt-fake", { reasoningEffort: "medium" }, "medium", undefined, "medium"],
    ["rejects a mismatched expansion", "gpt-fake", { reasoningEffort: "high" }, "low", undefined, undefined],
    ["does not infer effort from the variant", "gpt-fake", {}, "low", undefined, undefined],
    ["does not expand an absent option", "gpt-fake", { reasoningEffort: "low" }, undefined, undefined, undefined],
    ["keeps compatibility clamping", "gpt-6-astra", { reasoningEffort: "none" }, "none", undefined, "low"],
    ["respects a known effort ladder", "gpt-5.4", { reasoningEffort: "custom" }, "custom", undefined, undefined],
    ["keeps the stored override", "gpt-5.4", { reasoningEffort: "low" }, "low", "high", "high"],
    ["does not restore a superseded preset", "gpt-fake", { reasoningEffort: "low" }, "low", "high", undefined],
  ] as const)("explicit live variant: %s", async (_name, modelID, preset, expanded, stored, expected) => {
    //#given
    const sessionID = "ses_chat_params"
    if (stored !== undefined) setSessionPromptParams(sessionID, { options: { reasoningEffort: stored } })
    const input = {
      sessionID,
      agent: "build",
      model: { providerID: "openai", id: modelID, capabilities: { reasoning: true }, variants: { low: preset } },
      provider: { info: { id: "openai" } },
      message: Object.freeze({ model: Object.freeze({ variant: "low" }) }),
    }
    const output: ChatParamsOutput = { options: expanded === undefined ? {} : { reasoningEffort: expanded } }

    //#when
    await createChatParamsHandler()(input, output)

    //#then
    expect(output.options).toEqual(expected === undefined ? {} : { reasoningEffort: expected })
  })

  test("applies stored params and live limits for the SDK provider context", async () => {
    //#given
    setSessionPromptParams("ses_chat_params", {
      temperature: 0.4,
      topP: 0.7,
      maxOutputTokens: 16_000,
      options: { thinking: { type: "enabled", budgetTokens: 4096 } },
    })
    const input = {
      sessionID: "ses_chat_params",
      agent: "oracle",
      model: {
        providerID: "custom-provider",
        id: "live-capability-model",
        capabilities: { temperature: false, reasoning: false },
        limit: { output: 8192 },
      },
      provider: { source: "config", info: { id: "custom-provider" }, options: {} },
      message: {},
    }
    const output: ChatParamsOutput = {
      temperature: 0.1,
      topP: 1,
      maxOutputTokens: 2048,
      options: { existing: true },
    }

    //#when
    await createChatParamsHandler()(input, output)

    //#then
    expect(output).toEqual({
      topP: 0.7,
      maxOutputTokens: 8192,
      options: { existing: true },
    })
  })

  test("prefers the live model over stale cached capabilities", async () => {
    //#given
    sharedModule.writeProviderModelsCache({
      connected: ["custom-provider"],
      models: {
        "custom-provider": [
          {
            id: "live-capability-model",
            temperature: false,
            reasoning: false,
            variants: { low: {} },
            limit: { output: 2048 },
          },
        ],
      },
    })
    const input = {
      sessionID: "ses_chat_params",
      agent: { name: "oracle" },
      model: {
        providerID: "custom-provider",
        id: "live-capability-model",
        capabilities: { temperature: true, reasoning: true },
        variants: { low: {}, high: {} },
        limit: { output: 8192 },
      },
      provider: { id: "custom-provider" },
      message: { variant: "high" },
    }
    const output: ChatParamsOutput = {
      temperature: 0.4,
      maxOutputTokens: 16_000,
      options: { thinking: { type: "enabled", budgetTokens: 4096 } },
    }

    //#when
    await createChatParamsHandler()(input, output)

    //#then
    expect(input.message.variant).toBe("high")
    expect(output).toEqual({
      temperature: 0.4,
      maxOutputTokens: 8192,
      options: { thinking: { type: "enabled", budgetTokens: 4096 } },
    })
  })
})
