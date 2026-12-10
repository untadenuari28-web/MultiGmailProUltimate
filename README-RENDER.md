# MultiGmail Pro Ultimate — Render + Supabase

## Deploy
Create a Render **Web Service** from this folder/repository. Runtime: Node. Build command: `npm install`. Start command: `npm start`.

## Required Render environment variables
- `DATABASE_URL`: Supabase PostgreSQL connection URI. Use Supabase **Session pooler** URI if available; keep its password private.
- `APP_PASSWORD`: a long, unique password for this app's admin login.
- `TOKEN_ENCRYPTION_KEY`: base64 encoding of exactly 32 cryptographically random bytes.
- `GOOGLE_CLIENT_ID`: OAuth client ID from Google Cloud.
- `GOOGLE_CLIENT_SECRET`: OAuth client secret from Google Cloud.
- `GOOGLE_REDIRECT_URI`: `https://YOUR-RENDER-SERVICE.onrender.com/api/auth/google/callback`

## Database schema
In Supabase SQL Editor, run the contents of `schema.sql` once. (If the equivalent tables already exist, `CREATE TABLE IF NOT EXISTS` is safe.)

## Google OAuth
After Render creates the service URL, set `GOOGLE_REDIRECT_URI` to the exact callback URL above, and add that exact URL under Google Cloud Console > APIs & Services > Credentials > OAuth 2.0 Client > Authorized redirect URIs. Also add the Render origin to Authorized JavaScript origins if the console asks for it.

## Notes
- Keep all secrets private; never commit `.env` or secrets to GitHub.
- Render Free web services sleep after inactivity and use ephemeral local storage; this app stores persistent data in Supabase.
- Google OAuth scopes `gmail.modify` and `gmail.send` are sensitive; consent-screen testing/verification and refresh-token policies apply.
