# Staff account activation

Owners and authorized administrators create staff from **Settings → Users** on
web or **Users & roles** in the mobile app. AllShops generates an employee ID,
a high-entropy temporary password and a one-time activation token. Only hashes
are stored; the plaintext temporary password exists only long enough to place
it in the invitation email.

The recipient activates the assigned role and branch through the email button,
then signs in with the temporary password. `mustChangePassword` restricts the
authenticated session to `/auth/me`, logout and
`/auth/change-temporary-password` until a different private password is saved.
The private password is never shown to the inviting administrator.

Each company receives a unique numeric code from 1 to 999. Find it in
**Settings → Users** and in staff invitations. On a new device, staff select
**Employee number** and enter the company code, their four-digit employee
number, and their password. AllShops remembers the workspace after sign-in.
For a remembered workspace, use **Enter a different company code** to switch.
Admins can also share a company sign-in link. The API still accepts previous
company codes sent by older app versions. Employee numbers remain unique
within each company. Numeric company codes are assigned once and are never
recycled.

Invitations created or resent from mobile use `/mobile/*` email links. Android
App Links open those links directly in `com.allshops.pos` when domain
verification succeeds. The handoff page also invokes the `allshops://account`
scheme for installed Android and iOS apps, then falls back to the equivalent
web form if the app is unavailable. Web-originated emails remain in the web
activation/reset flow.

Resending a pending invitation revokes older invitation tokens, rotates the
temporary password and emails the replacement credentials. Password-reset
links remain one-time, expire after one hour and clear the forced-change flag
after the new password is saved.
