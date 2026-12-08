# A person signs kj in to Linear with OAuth through a public Karajan app, so the Linear board needs no LINEAR_API_KEY

Status: proposed
Date: 2026-12-08

## Context

Teams like TRIBBU keep Linear as their source of truth and want it as the kj board (kj hu backend linear). Today the Linear connector reads LINEAR_API_KEY, so every person must create and export a personal API key. The Linear MCP of the host agent does not help: kj gates, git hooks and kj hu run as their own process and cannot use the session of the host. Linear supports OAuth 2.0 with PKCE for public clients: no client secret, and the token refreshes with the client id alone.

## Decision

Karajan registers one public OAuth application in Linear; its client id ships inside kj (it is not a secret under PKCE). kj login linear opens the browser, runs the PKCE S256 flow against a loopback redirect, and stores the access and refresh tokens in the Karajan home, file mode 0600, never in a repo yml. The Linear connector takes LINEAR_API_KEY when exported, else the stored token, refreshing it when it expires; when it cannot, kj stops and asks for kj login linear again. kj logout linear deletes the stored token. Every action lands in Linear as the person who signed in, with their permissions.

## Consequences

Zero setup per team: a person signs in once per machine. The OAuth app belongs to the Karajan maintainer account; if it is revoked every login stops until a new client id ships. A loopback port must be free during login. LINEAR_API_KEY keeps working for CI and for whoever prefers a key.
