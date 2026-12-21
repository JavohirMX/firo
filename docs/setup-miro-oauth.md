# Setting Up "Connect Miro" (1-Click OAuth Import)

This guide is for **Firo server maintainers**. Once configured, end users can click **Connect Miro** in the import modal on any browser (Chrome, Safari, Firefox, Edge) to import boards, images, and full **Miro Docs** without DevTools, bookmarklets, or `.rtb` files.

If these environment variables are not set, Firo automatically falls back to the offline **Bookmarklet + `.rtb`** flow.

## 1. Create a Miro Developer App

1. Open [Miro Developer Settings](https://miro.com/app/settings/user-profile/apps) and click **Create new app**.
2. Give the app a name (e.g., `Firo Import`) and select a team.
3. Under **Redirect URI for OAuth2.0**, add:
   ```text
   https://<your-firo-domain>/api/miro/auth/callback
   ```
   For local development:
   ```text
   http://localhost:8080/api/miro/auth/callback
   ```
4. Under **Permissions**, enable **`boards:read`**.
5. Copy the **Client ID** and **Client Secret**.

## 2. Configure Environment Variables

Set these variables on `apps/server`:

```sh
MIRO_CLIENT_ID=<your-miro-client-id>
MIRO_CLIENT_SECRET=<your-miro-client-secret>
MIRO_REDIRECT_URI=https://<your-firo-domain>/api/miro/auth/callback
FIRO_TOKEN_SECRET=<random-32-byte-secret>
```

Generate a strong `FIRO_TOKEN_SECRET` with:

```sh
node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))'
```

When serving over HTTPS, also enable:

```sh
FIRO_SECURE_COOKIES=true
```

## 3. Restart the Server

Restart `apps/server`. Verify the endpoint responds with `configured: true`:

```sh
curl http://localhost:8080/api/miro/status
```

```json
{ "configured": true, "connected": false }
```

## Token Storage

- **Signed-in Firo users:** OAuth access/refresh tokens are encrypted with **AES-256-GCM** using `FIRO_TOKEN_SECRET` and stored in the `miro_connections` SQLite table.
- **Anonymous / local-first users:** Encrypted tokens are stored in an `HttpOnly; SameSite=Lax` cookie (`firo_miro_session`, scoped to `/api/miro`).
- Users can revoke their stored connection anytime by clicking **Disconnect** in the Miro import modal.
