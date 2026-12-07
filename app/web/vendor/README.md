# Vendored libraries

| File | Library | Version | Source | License |
|---|---|---|---|---|
| `gsap.min.js` | GSAP core | 3.15.1 | npm package `gsap` (`dist/`) | GSAP Standard "no charge" license: https://gsap.com/standard-license |
| `ScrollTrigger.min.js` | GSAP ScrollTrigger plugin | 3.15.1 | npm package `gsap` (`dist/`) | same |

Served from this server (not a CDN) so the page's Content-Security-Policy can stay `script-src 'self'`.
To update: `npm pack gsap@<version>`, unpack it, and copy these two files from `package/dist/`.
