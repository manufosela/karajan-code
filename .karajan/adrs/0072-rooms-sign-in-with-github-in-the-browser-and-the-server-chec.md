# Rooms sign in with GitHub in the browser and the server checks membership with a Karajan GitHub App

Status: proposed
Date: 2026-12-04

## Context

Since 5.21.0 the HU Board sent the output of gh auth token to roomJoin for every GitHub repository it knew (KJC-BUG-0696, HU-5313, HU-5314). A user credential with write scopes left the machine, also for repositories of other accounts. Rooms are closed server-side and off in the client until they get a sign-in that never forwards it.

## Decision

A board proves who the person is with GitHub sign-in in its browser page (Firebase Auth GitHub provider or the OAuth device flow of a dedicated Karajan OAuth App), asking no repository scope: it only proves the login. The server never receives a token with access to repositories. Whether that login may enter a repository room is answered by a Karajan GitHub App installed on that repository with read-only metadata permission, using its own installation token on the server. Rooms are entered only for repositories the person turns on, never for every repository the board knows. ADR 0056 keeps what crosses a room; this replaces only how a board gets in. Chosen by the maintainer on 2026-12-04.

## Consequences

A repository that wants rooms installs the Karajan GitHub App (an owner action). The person signs in once in the browser. gh is no longer involved in rooms. Creating the OAuth App and the GitHub App is a maintainer action in GitHub.
