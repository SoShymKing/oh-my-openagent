import { cpSync, mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { prepareQuestionControl, questionControlTargets, upstreamQuestionControlSource } from "../bin/lib/question-control.js"

const engineRoot = new URL("../../", pathToFileURL(realpathSync(fileURLToPath(import.meta.resolve("@code-yeongyu/senpi")))))

/** Real pinned upstream sources, even when postinstall already prepared this local install. */
export function writeQuestionFixture(root) {
  for (const relative of questionControlTargets) {
    const source = readFileSync(new URL(relative, engineRoot), "utf8")
    const path = join(root, relative)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, upstreamQuestionControlSource(relative, source))
  }
}

/** Expose the real owner's closed-over functions without running transport startup. */
export function stageQuestionRuntime(root, target, prepared = true) {
  for (const directory of ["native", "vendor"]) {
    symlinkSync(fileURLToPath(new URL(directory, engineRoot)), join(root, directory), "junction")
  }
  const dependencies = fileURLToPath(new URL("../../", engineRoot))
  const modules = join(root, "node_modules")
  mkdirSync(modules, { recursive: true })
  for (const name of readdirSync(dependencies)) {
    if (name.startsWith(".")) continue
    if (name.startsWith("@")) {
      mkdirSync(join(modules, name))
      for (const member of readdirSync(join(dependencies, name))) {
        symlinkSync(realpathSync(join(dependencies, name, member)), join(modules, name, member), "junction")
      }
    } else {
      symlinkSync(realpathSync(join(dependencies, name)), join(modules, name), "junction")
    }
  }
  cpSync(new URL("package.json", engineRoot), join(root, "package.json"))
  writeQuestionFixture(root)
  cpSync(new URL("dist/bundle", engineRoot), join(root, "dist/bundle"), { recursive: true, force: false })
  if (prepared) prepareQuestionControl(root)

  const path = join(root, target)
  const original = readFileSync(path, "utf8")
  const worker = target.endsWith("/session-worker.js")
  const end = worker ? original.lastIndexOf("takeOverStdout();registerWebViewBroker(") : original.length
  const start = original.indexOf("createContext(excludeBeforeProviderRequestExtensionPath)")
  const contextEnd = original.indexOf("createToolContext(", start)
  if (end < 0 || start < 0 || contextEnd < 0) throw new Error("Pinned question test owner moved")
  writeFileSync(path, `${original.slice(0, end)}
${worker ? "init_ask_user();" : ""}
const questionTestContext = ({${original.slice(start, contextEnd)}}).createContext;
export { questionTestContext, startQuestion as questionTestStart, createAskUserTool as questionTestTool,
  freshEscapeResidueRetry as questionTestEscapeResidue, getPendingQuestions as questionTestPending,
  registerPendingQuestion as questionTestRegister, deliverQueuedQuestionOutcomes as questionTestDeliver };
`)
  return path
}
