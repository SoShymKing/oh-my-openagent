import { createHash } from "node:crypto"
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const base = "dist/core/extensions/"
const marker = "// omo question control"
// Exact Senpi 2026.12.20-15 npm owners. Each prelinked graph owns its own registry.
const declarationsByPath = {
  [`${base}builtin/ask-user/registry.d.ts`]: "55971c3e6d4ef2ca65bb3d9ae405a2c2f83d04961d1ac9279b6c2693876db200",
  [`${base}types.d.ts`]: "5a482c67c983e101e0914218f33f88609854f042e03170d273fc0c8e50d3664b",
}
const bundles = {
  "dist/bundle/chunks/chunk-SUGNOSM7.js": {
    digest: "759046e95a651b7e7b785750fcd79802b4cc62ffc6aa576b3ee703b421e8aeb5",
    request: "request", variant: "variant", pi: "pi", cancel: "cancel2", abort: "abort",
    attach: "attach3", opts: "opts", signal: "signal", settled: "settled",
  },
  "dist/bundle/chunks/session-worker.js": {
    digest: "9b25b50c0e7ef78414835f4859dd8f5c0193edd1db21209cad945168d46a751e",
    request: "request2", variant: "variant2", pi: "pi2", cancel: "cancel4", abort: "abort3",
    attach: "attach5", opts: "opts2", signal: "signal2", settled: "settled2",
  },
}
export const questionControlBundleTargets = Object.keys(bundles)
export const questionControlTargets = [...Object.keys(declarationsByPath), ...questionControlBundleTargets]
const digest = (source) => createHash("sha256").update(source).digest("hex")
const incompatible = (detail) => new Error(`omo-ai: question_control_incompatible: ${detail}`)
const declarations = `export interface QuestionControl {
    getPending(): Array<QuestionRequest & { deadlineAtMs: number }>;
    respond(input: {
        requestId: string;
        answers?: QuestionResponse["answers"];
        comment?: string;
        cancelled?: boolean;
    }): { success: true; requestId: string; outcome: QuestionResponse["status"] }
        | { success: false; error: "unknown_request" | "question_incomplete" | "invalid_response" };
}
`

function replace(source, before, after) {
  const start = source.indexOf(before)
  if (start < 0 || source.indexOf(before, start + before.length) >= 0) {
    throw incompatible(`binding ${before.slice(0, 90)}`)
  }
  return source.slice(0, start) + after + source.slice(start + before.length)
}

function transform(relative, source, undo = false) {
  const owner = bundles[relative]
  if (owner) return transformBundle(source, owner, undo)
  const [before, after] = relative === `${base}types.d.ts`
    ? ["export interface ExtensionContext {\n", `${declarations}export interface ExtensionContext {\n    readonly questions: QuestionControl;\n`]
    : ["    completion: Promise<QuestionResponse>;\n", "    completion: Promise<QuestionResponse>;\n    respond(response: QuestionResponse): boolean;\n"]
  return replace(source, undo ? after : before, undo ? before : after)
}

function transformBundle(source, owner, undo) {
  const runtime = readFileSync(new URL("./question-control-runtime.js", import.meta.url), "utf8")
  const { request, pi, cancel, abort, attach, opts, signal, settled } = owner
  // Terminal and session-worker bundles each own a registry. Keep the facade in that
  // graph; importing the modular registry would make its pending requests invisible.
  const inline = `function createOmoQuestionControl(sessionId) {\n${runtime
    .replace('import { getPendingQuestions } from "./registry.js"\n', "")
    .replace("export function createQuestionControl", "function createQuestionControl")}
return createQuestionControl(sessionId);\n}\n`
  for (const [before, after] of [
    ["function getPendingQuestions(sessionId)", `${inline}function getPendingQuestions(sessionId)`],
    ["get sessionManager(){return runner.assertActive(),runner.boundSessionManager()}", "get questions(){return runner.assertActive(),createOmoQuestionControl(()=>{return runner.assertActive(),runner.boundSessionManager().getSessionId()})},get sessionManager(){return runner.assertActive(),runner.boundSessionManager()}"],
    [`completion:completion.promise,cancel:${cancel}`, `completion:completion.promise,respond(response){if(${settled})return!1;return accept(response),!0},cancel:${cancel}`],
  ]) {
    source = replace(source, undo ? after : before, undo ? before : after)
  }
  const field = (name) => owner[name] === name ? name : `${name}:${owner[name]}`
  const block = source.match(new RegExp(`unregister=registerPendingQuestion\\(sessionId,\\{${field("request")},[\\s\\S]*?${signal}\\?\\.addEventListener\\("abort",${abort},\\{once:!0\\}\\);`))?.[0]
  if (!block) throw incompatible("bundled registration/arrival")
  const arrival = `${pi}.events.emit(ASK_USER_ASKED_EVENT,{ctx,${field("request")},${field("variant")}})`
  const blocked = `emitQuestionBlocked(${pi},${request})`
  const beforeListener = `${blocked},${signal}?.addEventListener`
  const tail = `return ${signal}?.aborted?${abort}():${attach}(),completion.promise}`
  const guardedTail = `if(!${settled})${arrival};return ${settled}?completion.promise:(${signal}?.aborted?${abort}():${attach}(),completion.promise)}`
  const draft = `let draft={answers:{}},${opts}=`
  // Install the responder after accept() is initialized. Notify arrival after the
  // blocked event so a synchronous answer cannot leave a stale blocked indicator.
  source = replace(source, block, "")
  if (undo) {
    source = replace(source, guardedTail, tail)
    source = replace(source, draft, `${replace(block, beforeListener, `${arrival},${beforeListener}`)}${draft}`)
  } else {
    source = replace(source, tail, `${replace(block, `,${arrival}`, "")}${guardedTail}`)
  }
  return source
}

/** Also used by fixtures to recover the pinned upstream bytes after local preparation. */
export function upstreamQuestionControlSource(relative, source) {
  const prepared = source.startsWith(`${marker}\n`)
  const original = prepared ? transform(relative, source.slice(marker.length + 1), true) : source
  if (digest(original) !== (bundles[relative]?.digest ?? declarationsByPath[relative])) throw incompatible(`source ${relative}`)
  // Reverse validation alone must not accept a corrupted or partly prepared output.
  if (prepared && `${marker}\n${transform(relative, original)}` !== source) throw incompatible(`prepared ${relative}`)
  return original
}

/** Preflight every file first; callers can preflight before other installed-engine preparations. */
export function planQuestionControl(senpiRoot) {
  const files = []
  let alreadyPrepared
  for (const relative of questionControlTargets) {
    const path = join(senpiRoot, relative)
    if (!existsSync(path)) throw incompatible(`target_missing ${relative}`)
    const source = readFileSync(path, "utf8")
    const prepared = source.startsWith(`${marker}\n`)
    alreadyPrepared ??= prepared
    if (prepared !== alreadyPrepared) throw incompatible("partial_preparation")
    const original = upstreamQuestionControlSource(relative, source)
    files.push({ path, source, prepared: prepared ? source : `${marker}\n${transform(relative, original)}` })
  }
  return files
}

export function prepareQuestionControl(senpiRoot) {
  for (const { path, source, prepared } of planQuestionControl(senpiRoot)) {
    if (source !== prepared) {
      // Bun installs can hardlink these files to a shared package cache.
      // Replace the installed directory entry instead of modifying that shared inode.
      const temporary = `${path}.omo-question-${process.pid}`
      writeFileSync(temporary, prepared)
      renameSync(temporary, path)
    }
  }
}
