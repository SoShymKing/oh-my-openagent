import { afterEach, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { ensureEnginePrepared, ENGINE_PREPARED_STAMP, prepareInstalledEngine } from "../bin/lib/engine-prepare.js"
import { planQuestionControl, questionControlBundleTargets, questionControlTargets, upstreamQuestionControlSource } from "../bin/lib/question-control.js"
import { writeQuestionFixture } from "./question-control.fixture.mjs"

const roots = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
const patchScript = fileURLToPath(new URL("../bin/senpi-patch.mjs", import.meta.url))
const ua = "node_modules/@earendil-works/pi-ai/dist/api/anthropic-messages.js"
const css = "node_modules/css-tree/lib/data-patch.js"
const observed = [...questionControlTargets, ua, css, "dist/bundle/ua-fixture.js", ENGINE_PREPARED_STAMP]
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "omo-question-package-"))
  roots.push(root)
  writeQuestionFixture(root)
  for (const [relative, source] of [
    [ua, 'const claudeCodeVersion = "2.1.251";\n'],
    ["dist/bundle/ua-fixture.js", 'const claudeCodeVersion = "2.1.251";\n'],
    ["node_modules/css-tree/package.json", '{"name":"css-tree","version":"3.2.1","type":"module"}'],
    ["node_modules/css-tree/data/patch.json", '{"properties":{"color":{"syntax":"<color>"}}}'],
    [css, "import { createRequire } from 'module';\nconst require = createRequire(import.meta.url);\nconst patch = require('../data/patch.json');\nexport default patch;\n"],
  ]) {
    const path = join(root, relative)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, source)
  }
  return root
}
const snapshot = (root) => observed.map((relative) => existsSync(join(root, relative)) ? readFileSync(join(root, relative), "utf8") : null)
const patch = (root) => spawnSync(process.execPath, [patchScript], { env: { ...process.env, OMO_SENPI_PATCH_ROOT: root }, encoding: "utf8" })

describe("shared question preparation", () => {
  test("postinstall and the engine-swap invocation prepare the actual graph once", () => {
    const root = fixture()
    const originalUa = readFileSync(join(root, ua), "utf8")
    const result = patch(root)
    expect(result.stderr).toBe("")
    expect(result.status).toBe(0)
    expect(planQuestionControl(root).every(({ source, prepared }) => source === prepared)).toBe(true)
    expect(readFileSync(join(root, ua), "utf8")).toBe(originalUa)
    expect(readFileSync(join(root, css), "utf8")).not.toContain("createRequire")
    const first = snapshot(root)
    expect(patch(root).status).toBe(0)
    expect(snapshot(root)).toEqual(first)
  })

  test("same-version launch stamp cannot conceal missing facade preparation", () => {
    const root = fixture()
    writeFileSync(join(root, ENGINE_PREPARED_STAMP), "5.1.43\n")
    const reports = []
    ensureEnginePrepared({ senpiRoot: root, omoVersion: "5.1.43", reinstallCommand: "reinstall", report: (line) => reports.push(line) })
    expect(reports).toEqual([])
    expect(planQuestionControl(root).every(({ source, prepared }) => source === prepared)).toBe(true)
    const target = join(root, questionControlBundleTargets[0])
    writeFileSync(target, "export {}\n")
    ensureEnginePrepared({ senpiRoot: root, omoVersion: "5.1.43", reinstallCommand: "reinstall", report: (line) => reports.push(line) })
    expect(reports[0]).toContain("question_control_incompatible")
    expect(readFileSync(target, "utf8")).toBe("export {}\n")
  })

  for (const [defect, target] of [
    ...["missing declaration", "renamed declaration", "partial preparation"].map((defect) => [defect, questionControlTargets[0]]),
    ...questionControlBundleTargets.flatMap((target) => ["missing bundle owner", "renamed bundled binding", "partial bundled preparation", "malformed prepared bundle"].map((defect) => [defect, target])),
  ]) {
    test(`postinstall rejects ${defect} (${target}) before writing any engine file`, () => {
      const root = fixture()
      if (defect === "missing declaration" || defect === "missing bundle owner") rmSync(join(root, target))
      if (defect === "renamed declaration") {
        const path = join(root, target)
        writeFileSync(path, readFileSync(path, "utf8").replace("completion: Promise", "renamedCompletion: Promise"))
      }
      if (defect === "renamed bundled binding") {
        const path = join(root, target)
        writeFileSync(path, readFileSync(path, "utf8").replace("function startQuestion(", "function renamedStartQuestion("))
      }
      if (defect === "partial preparation") {
        const first = planQuestionControl(root)[0]
        writeFileSync(first.path, first.prepared)
      }
      if (defect === "partial bundled preparation") {
        prepareInstalledEngine(root)
        const path = join(root, target)
        writeFileSync(path, upstreamQuestionControlSource(target, readFileSync(path, "utf8")))
      }
      if (defect === "malformed prepared bundle") {
        prepareInstalledEngine(root)
        const path = join(root, target)
        writeFileSync(path, readFileSync(path, "utf8").replace("get questions(){", "get renamedQuestions(){"))
      }
      const before = snapshot(root)
      const result = patch(root)
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain("question_control_incompatible")
      expect(snapshot(root)).toEqual(before)
    })
  }

  test("direct binary build preflights the installed graph before staging or compilation", async () => {
    const root = fixture()
    rmSync(join(root, questionControlTargets[0]))
    const source = readFileSync(new URL("../../../script/build-omo-binary.ts", import.meta.url), "utf8")
    const js = new Bun.Transpiler({ loader: "ts" }).transformSync(source)
    const start = js.indexOf("async function buildReleaseBinary(")
    const end = js.indexOf("function parseBuildInfoValue(", start)
    expect(start).toBeGreaterThan(0)
    const build = new Function("existsSync", "compileEntry", "prepareInstalledEngine", "senpiPackageDir", `${js.slice(start, end)}; return buildReleaseBinary`)(
      () => true, "compile-entry.ts", prepareInstalledEngine, root,
    )
    await expect(build({}, {})).rejects.toThrow("question_control_incompatible")
  })

  test("the real prelinked facade and registry compile together and work without source files", () => {
    const root = fixture()
    prepareInstalledEngine(root)
    const owner = readFileSync(join(root, questionControlBundleTargets[0]), "utf8")
    const start = owner.indexOf("var sessions2=new Map,outcomes=new Map;function queueQuestionOutcome(")
    const end = owner.indexOf("import{", start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const entry = join(root, "probe.js")
    writeFileSync(join(root, "dist", "question-graph.js"), `${owner.slice(start, end)}
export { createOmoQuestionControl, registerPendingQuestion };`)
    writeFileSync(entry, `
import { createOmoQuestionControl, registerPendingQuestion } from "./dist/question-graph.js";
const request = { requestId: "bundled", questions: [], waitForAnswer: false, timeoutMs: 123 };
let accepted = 0;
let remove;
remove = registerPendingQuestion("scope", { request, pending: { deadlineAtMs: 123 }, respond() { accepted++; remove(); return true; } });
const control = createOmoQuestionControl(() => "scope");
if (control.getPending().length !== 1 || !control.respond({ requestId: "bundled", answers: {}, comment: "yes" }).success
  || control.getPending().length !== 0 || accepted !== 1) throw new Error("broken compiled question graph");
console.log("question-graph-ok");
`)
    const output = join(root, process.platform === "win32" ? "probe.exe" : "probe")
    const build = spawnSync(process.execPath, ["build", "--compile", "--no-compile-autoload-bunfig", entry, "--outfile", output], { encoding: "utf8" })
    expect(build.stderr).not.toContain("error:")
    expect(build.status).toBe(0)
    rmSync(join(root, "dist"), { recursive: true, force: true })
    rmSync(entry)
    const execution = spawnSync(output, [], { encoding: "utf8", cwd: root })
    expect(execution.status).toBe(0)
    expect(execution.stdout.trim()).toBe("question-graph-ok")
  })
})
