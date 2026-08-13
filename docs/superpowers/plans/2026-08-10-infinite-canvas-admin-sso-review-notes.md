# Infinite Canvas Admin SSO Plan Review Notes

This file is a mandatory companion to 2026-08-10-infinite-canvas-admin-sso.md. Apply these corrections while executing the numbered tasks.

## Spec coverage corrections

1. Task 5 ticket tests must also reject an incorrect HMAC secret and a ticket whose expiration is already in the past:

~~~go
invalid := []string{
    signedCanvasTicket(t, secret, "user", CanvasSSOIssuer, CanvasSSOAudience, "role", now),
    signedCanvasTicket(t, secret, "admin", "foreign", CanvasSSOAudience, "issuer", now),
    signedCanvasTicket(t, secret, "admin", CanvasSSOIssuer, "foreign", "audience", now),
    signedCanvasTicket(t, "abcdef0123456789abcdef0123456789", "admin", CanvasSSOIssuer, CanvasSSOAudience, "signature", now),
    signedCanvasTicket(t, secret, "admin", CanvasSSOIssuer, CanvasSSOAudience, "expired", now.Add(-2*time.Minute)),
}
~~~

2. Task 3 must import CanvasSSOTicket from the workbench types module when adding WorkbenchApi.canvasSSOTicket.

3. InfiniteCanvasPage and AuthProvider must import the same CANVAS_LOGOUT_EVENT constant from auth-events.ts. Do not duplicate the event name in multiple files.

4. Every full Canvas page load must begin in the checking state and clear persisted Canvas auth before rendering. A valid cached JWT alone must never change the gate to active.

5. The direct Canvas domain acceptance check must be run after an SSO session has previously been stored, proving that a historical token cannot bypass the parent handshake.

## Deployment correction

Each PowerShell step may run in a fresh child process, so Task 9 must rehydrate the secret from the Windows user environment before both build and restart:

~~~powershell
$env:CANVAS_SSO_SECRET = [Environment]::GetEnvironmentVariable('CANVAS_SSO_SECRET', 'User')
$env:CANVAS_SSO_ADMIN_ONLY = 'true'
$env:NEXT_PUBLIC_CANVAS_SSO_ADMIN_ONLY = 'true'
$env:NEXT_PUBLIC_WORKBENCH_ORIGIN = 'https://app.changyicn.com'
if ([string]::IsNullOrWhiteSpace($env:CANVAS_SSO_SECRET)) { throw 'CANVAS_SSO_SECRET is missing' }
~~~

The Go build does not need the secret, but the restarted server process does. Run start-infinite-canvas.ps1 from the same PowerShell process after setting these variables, or modify that script to load CANVAS_SSO_SECRET from the User environment before Start-Process.

## Self-review result

- Spec coverage: outer admin gate, one-time ticket, strict origins, inner login removal, legacy-token rejection, logout, frame policy, model acceptance, deployment, and rollback-safe environment flags are covered.
- Placeholder scan: no TBD, TODO, deferred implementation, or unspecified error-handling steps remain.
- Type consistency: the shared names are CanvasSSOTicket, CanvasSSOTicketClaims, CanvasSSOAuthSource, CANVAS_LOGOUT_EVENT, canvas:sso-ready, canvas:sso-ticket, and canvas:sso-logout.

