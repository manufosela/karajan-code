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
const runInfo = (text) => `<RunInfo computerName="x" outcome="Error" timestamp="2026-12-09T03:04:12.0000000+01:00"><Text>${escape(text)}</Text></RunInfo>`;
/** A TRX with results and, after them, an `Error` RunInfo per text. */
export const trxWithErrors = (texts, ...tests) => trx(...tests).replace("</TestRun>", `<ResultSummary outcome="Failed"><RunInfos>${texts.map(runInfo).join("")}</RunInfos></ResultSummary></TestRun>`);
/** The TRX of a framework whose test host did not start: no result, and a RunInfo that says why. */
export const trxNotRun = (text) => `<?xml version="1.0" encoding="utf-8"?>
<TestRun><ResultSummary outcome="Failed"><Counters total="0" executed="0" passed="0" failed="0" />
<RunInfos>${runInfo(text)}</RunInfos></ResultSummary></TestRun>`;
