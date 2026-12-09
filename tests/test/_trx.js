// HU-5609: TRX fixtures in the shapes `dotnet test --logger trx` writes (.NET SDK 8).
const escape = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("\r", "&#xD;");
const definition = ({ className, name }, i) => `<UnitTest name="${name}" storage="x.dll" id="id-${i}"><Execution id="e-${i}" /><TestMethod codeBase="x.dll" adapterTypeName="executor://x" className="${className}" name="${name}" /></UnitTest>`;
function result({ name, outcome = "Passed", message, stack = "at X() in /x.cs:line 1" }, i) {
  const open = `<UnitTestResult testId="id-${i}" testName="${name}" outcome="${outcome}" duration="00:00:00.001"`;
  if (message === undefined) return `${open} />`;
  return `${open}><Output><ErrorInfo><Message>${escape(message)}</Message><StackTrace>${escape(stack)}</StackTrace></ErrorInfo></Output></UnitTestResult>`;
}
export const trx = (...tests) => `<?xml version="1.0" encoding="utf-8"?>
<TestRun><Results>${tests.map(result).join("\n")}</Results>
<TestDefinitions>${tests.map(definition).join("\n")}</TestDefinitions></TestRun>`;
