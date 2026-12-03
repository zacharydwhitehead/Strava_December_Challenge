# Strava challenge deployment

The GitHub Pages site is a public frontend. The Render service handles Strava OAuth and stores encrypted tokens on a persistent disk.

## Deploy the backend

1. Deploy this repository to Render using `render.yaml`. The service uses a paid instance because token storage requires a persistent disk.
2. In the Render service dashboard, open **Environment** and add `STRAVA_CLIENT_ID` (the Strava API application ID) and `STRAVA_CLIENT_SECRET` (the application secret) as private environment variables. `sync: false` in `render.yaml` declares these variables but does not fill in their values.
3. Generate a Fernet key locally and set it as `TOKEN_ENCRYPTION_KEY` in Render. For example:

   ```sh
   python3 -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
   ```

   Keep this key private and backed up. Losing it makes the stored tokens unreadable.
4. In the Strava API application settings, set the authorization callback domain to the Render service hostname, such as `strava-december-api.onrender.com`. The callback URL is `https://<render-service-hostname>/oauth/callback`.
5. After deployment, set `window.STRAVA_API_BASE_URL` in `strava_config.js` to the Render service URL, then publish the updated GitHub Pages files.
6. If the GitHub Pages URL or custom domain differs from the values in `render.yaml`, update `SITE_URL` and `ALLOWED_ORIGINS` in Render.

After changing environment variables, save the changes and wait for Render to restart/redeploy the service. Never put the client secret or encryption key in GitHub Pages files or commit them to the repository.

## Connect the runners

Open the challenge page and use each runner's connect link. Each runner must authorize their own Strava account, and the profile name must match the roster. The app requests `activity:read`; only activities marked public by Strava are included in totals and details. Activity cards show pace per mile and average heart rate when Strava provides it.

The backend's `/health` endpoint can be used to confirm that the Render service is running.
