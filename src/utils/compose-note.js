/** HU-5199: one line when `docker compose up` replaced an existing container (an old one published on every interface). */
export function withRecreationNote(res, containerName) {
  if (res.exitCode !== 0 || !/\bRecreated\b/.test(`${res.stdout}\n${res.stderr}`)) return res;
  const note = `${containerName} recreated by docker compose: its port is published on 127.0.0.1 only, volumes kept`;
  return { ...res, stdout: [res.stdout, note].filter(Boolean).join("\n"), notice: note };
}
