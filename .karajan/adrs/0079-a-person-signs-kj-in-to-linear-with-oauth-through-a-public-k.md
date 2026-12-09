# A person signs kj in to Linear with OAuth through their team's own app, so the Linear board needs no LINEAR_API_KEY

Status: proposed
Date: 2026-12-08

## Context

Teams like TRIBBU keep Linear as their source of truth and want it as the kj board (kj hu backend linear). Today the Linear connector reads LINEAR_API_KEY, so every person must create and export a personal API key. The Linear MCP of the host agent does not help: kj gates, git hooks and kj hu run as their own process and cannot use the session of the host. Linear supports OAuth 2.0 with PKCE for public clients: no client secret, and the token refreshes with the client id alone.

## Decision

Each team registers its own OAuth application in its Linear workspace; kj ships no client id and publishes none. When a person chooses Linear as their board (kj init, kj hu backend linear), kj asks for the client id of their team's app, which the team shares among its members by its own secure means. kj takes it from the LINEAR_CLIENT_ID environment variable when exported, else keeps it in the Karajan home, in the 0600 credentials file next to the tokens; never in any kj yml, never in the repo, never on the web. kj login linear reads it from there (asking for it the first time it is missing), opens the browser, runs the PKCE S256 flow against a loopback redirect, and stores the access and refresh tokens in the Karajan home, file mode 0600, never in a repo yml. The Linear connector takes LINEAR_API_KEY when exported, else the stored token, refreshing it when it expires; when it cannot, kj stops and asks for kj login linear again. kj logout linear deletes the stored token. Every action lands in Linear as the person who signed in, with their permissions.

## Consequences

One setup per team (register the app) and one per person (give the client id when choosing Linear, then sign in once per machine). The OAuth app belongs to the team, not to Karajan: revoking it stops that team's logins only, and a new client id is a configuration change, not a kj release. A loopback port must be free during login. LINEAR_API_KEY keeps working for CI and for whoever prefers a key.
