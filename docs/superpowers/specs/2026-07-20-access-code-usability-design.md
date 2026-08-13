# Access Code Usability Design

## Goal

Remove the redundant credential field from the authenticated batch workbench and make temporary access-code creation unambiguous.

## Design

- Authentication remains on the login page. `SofaStudio` receives the authenticated API client and does not ask for the credential again.
- The bridge indicator remains unchanged.
- A customer note is optional. When blank, the client sends a timestamped default display name.
- A newly created access code is shown prominently once with a copy action, then the list reloads.
- Existing server-side hash-only storage and admin authorization remain unchanged.

## Verification

- Component tests prove the batch workbench has no credential input.
- Component tests prove a blank note creates a code, renders it, and reloads the list.
- Full tests, typecheck, build, and production smoke checks must pass.
