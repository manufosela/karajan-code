// HTTP client for Linear's GraphQL API. The key goes only in the Authorization header and never into an error.
import { BoardOfflineError, BoardRejectedError } from "./board-errors.js";

const URL = "https://api.linear.app/graphql";

// HU-5617: LINEAR_API_KEY goes raw as before; else getToken() is asked before each request and its token goes as
// Bearer, so the token stored now is the one sent. HU-5618: a 401 with that token is retried once, telling
// getToken({ rejected }) which token Linear refused.
export function createClient({ apiKey, getToken, fetch = globalThis.fetch }) {
  if (!apiKey && typeof getToken !== "function") throw new BoardRejectedError("Linear needs the key in the LINEAR_API_KEY environment variable");
  const credential = async (retry = {}) => {
    if (apiKey) return { secret: apiKey, authorization: apiKey };
    const token = await getToken(retry);
    return { secret: token, authorization: `Bearer ${token}` };
  };

  const request = async (query, variables, retry) => {
    const { secret, authorization } = await credential(retry);
    const clean = (text) => String(text).split(secret).join("[redacted]");
    let res;
    try {
      res = await fetch(URL, { method: "POST", headers: { "content-type": "application/json", authorization }, body: JSON.stringify({ query, variables }) });
    } catch (err) {
      throw new BoardOfflineError(`Linear unreachable: ${clean(err.message)}`);
    }
    const rateLimited = () => new BoardOfflineError(`Linear rate limit: retry in ${res.headers.get("retry-after") ?? "unknown"} seconds`);
    if (res.status === 429) throw rateLimited();
    if (res.status >= 500) throw new BoardOfflineError(`Linear unreachable: HTTP ${res.status}`);
    if (res.status === 401 && !apiKey && !retry) return request(query, variables, { rejected: secret });
    if (res.status === 401 || res.status === 403) throw new BoardRejectedError(`Linear refused the key (HTTP ${res.status})`);
    const body = await res.json().catch((e) => (e instanceof SyntaxError ? {} : Promise.reject(new BoardOfflineError(`Linear unreachable: ${clean(e.message)}`))));
    if (body.errors?.some((e) => e.extensions?.code === "RATELIMITED")) throw rateLimited();
    if (body.errors?.length) throw new BoardRejectedError(`Linear refused the request: ${clean(body.errors.map((e) => e.message).join("; "))}`);
    if (!res.ok || !body.data) throw new BoardRejectedError(`Linear answered HTTP ${res.status} without data`);
    return body.data;
  };
  return (query, variables = {}) => request(query, variables);
}
