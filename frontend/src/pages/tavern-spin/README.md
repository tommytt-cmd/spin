# Tavern spin page

Tavern React page, served as the application home route (`/`).

From `frontend`, run `npm run dev` and open:
`http://localhost:5173/`

The standalone entry is also available at `/src/pages/tavern-spin/index.html`.

Uses the existing Elysium token/vault environment configuration and relay. Enter a holder address to check eligibility; spins are sponsored, limited to one per ten minutes, and HYPE is paid by the vault. HUD bars show pool balance and cooldown. Eight reward labels come from the vault. Pending settlements persist locally and can be retried.

The generated background and SVG icons recreate the composition, using newly created artwork.

Standalone production build without changing existing configuration:

```sh
npx vite build --configLoader runner --config src/pages/tavern-spin/vite.config.ts
```

Output: `dist-tavern-spin/src/pages/tavern-spin/index.html`.
