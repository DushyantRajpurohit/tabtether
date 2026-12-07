# tabtether site

The landing page and setup guide for [tabtether](https://github.com/DushyantRajpurohit/tabtether). Astro (static), GSAP + Lenis, self-hosted Geist.

```sh
npm install
npm run dev      # http://localhost:4321
npm run build    # static output in dist/
```

- All copy lives in `src/data/site.ts`, including the replay's steps.
- Design decisions are in `DESIGN.md`.
- Live at https://tabtether.pages.dev (Cloudflare Pages, direct upload, no Git integration). The URL lives in three places: `astro.config.mjs`, `public/robots.txt` and `src/data/site.ts`.
- Deploy: `npm run build && npx wrangler pages deploy dist --project-name tabtether --branch main`.
- Deploy anywhere static: `npx wrangler pages deploy dist`, Netlify, Vercel or GitHub Pages.
