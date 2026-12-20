# Local copies of third-party assets used by the browser flow tests

The app's `index.html` loads its stylesheet, icon font and web fonts from
third-party hosts. The browser flow tests never reach those hosts: the fixtures
in `e2e/support/test.mjs` answer each request from the file at
`e2e/static/<host>/<path>`. These copies make the tested pages look the way
the app did when those hosts served it.

| URL requested by the app | Local copy | Source | SHA-256 |
| --- | --- | --- | --- |
| `//demo.productionready.io/main.css` | `demo.productionready.io/main.css` | Internet Archive capture [20210423113048](https://web.archive.org/web/20210423113048id_/https://demo.productionready.io/main.css). The same bytes are in the 2018-03-08 and 2025-11-22 captures, the last capture before the URL started returning 404. | `4250e46f8cf2cf549f7626bb28bb3763a656baedfa6f45efb620ccd58bbadd6a` |
| `//code.ionicframework.com/ionicons/2.0.1/css/ionicons.min.css` | `code.ionicframework.com/ionicons/2.0.1/css/ionicons.min.css` | npm package `ionicons@2.0.1` (`css/ionicons.min.css`); byte-identical to the live CDN file on 2026-12-20 | `92ac508220f5bb60ec94e07650528eb66625f82a4740ada068cde05365781286` |
| `…/ionicons/2.0.1/fonts/ionicons.eot` | `code.ionicframework.com/ionicons/2.0.1/fonts/ionicons.eot` | npm package `ionicons@2.0.1` | `7e330dc533abbb86deb9abcf4f53a4263915f2887fa0ec026c5de36c7db1a36d` |
| `…/ionicons/2.0.1/fonts/ionicons.svg` | `code.ionicframework.com/ionicons/2.0.1/fonts/ionicons.svg` | npm package `ionicons@2.0.1` | `554bf0b1eb27004fcd2981a18c87d681b7107cda51d92aeaf965d0ace2b12d7f` |
| `…/ionicons/2.0.1/fonts/ionicons.ttf` | `code.ionicframework.com/ionicons/2.0.1/fonts/ionicons.ttf` | npm package `ionicons@2.0.1` | `5e700835ec05293a3d0f9e354e7d038319d34521cd279e782198dff6d1dd58f2` |
| `…/ionicons/2.0.1/fonts/ionicons.woff` | `code.ionicframework.com/ionicons/2.0.1/fonts/ionicons.woff` | npm package `ionicons@2.0.1` | `a75e381026eced44f4e8d6ea4dc40e28e6a64dd953e8c0b6c239d1ac844c4a2d` |
| `//fonts.googleapis.com/css?family=Titillium+Web:700\|…` | `fonts.googleapis.com/css` | Fetched from Google Fonts on 2026-12-20 with a Chrome user agent | `2575d067f98d901ed79da03a019592076f0ec70e576fe04ec4f5d04a1c74a699` |
| `https://fonts.gstatic.com/s/…` (74 files) | `fonts.gstatic.com/s/…` | The `.woff2` files that stylesheet links to, fetched the same day | see `git ls-files -s` |
| `https://images.conduit.test/*.png` | `images.conduit.test/*.png` | Test-only avatars generated for the fixtures (the real default avatar host returns 404) | |

The stylesheet was served in two variants over the years (a minified one,
`173e454a…`, and this unminified one). The unminified file is used because it
was the one served last, and it is the original Conduit Sass output.
