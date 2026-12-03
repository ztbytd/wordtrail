# WTUi components

`wt-components.js` is a production IIFE exposing `window.WTUi`. Its matching
`wt-components.css` contains the selected Vant components and their style
dependencies. Both files are checked in; the application build reads these files
without installing Vue or Vant. Keep the generated Vue/Vant MIT notices.

## Fixed dependencies

| Package | Version |
| --- | --- |
| Vue | 3.5.46 |
| Vant | 4.10.2 |
| esbuild | 0.28.2 |

The reproducible source is checked in under [`source/`](source/):
`components.mjs` selects exports and styles, `build.mjs` bundles them, and
`package.json` plus `package-lock.json` pin the dependencies.

## Rebuild from the repository

Run from the application repository root with Node.js 24 or later:

```sh
npm ci --prefix vendor/source
npm run build --prefix vendor/source
npm run build
```

The vendor build writes directly to `vendor/wt-components.js` and
`vendor/wt-components.css`. Its paths resolve relative to `build.mjs`; it does
not require a separate checkout or machine-specific directory. Normal
application builds use the checked-in bundles and do not require this extra
dependency installation.

The entry exports these Vue APIs:

```js
export {
  createApp, h, reactive, computed, ref, nextTick,
  onMounted, onUpdated, onUnmounted, watch, watchEffect
} from 'vue';
```

It exports these Vant components plus a `versions` object:

```js
export {
  Button, Popup, Tabs, Tab, Progress, Tabbar, TabbarItem,
  ConfigProvider, Circle, Search, Icon, Field, Calendar, Stepper
} from 'vant';
export const versions = { vue: '3.5.46', vant: '4.10.2' };
```

Style entry imports:

```js
import 'vant/es/button/style/index.mjs';
import 'vant/es/popup/style/index.mjs';
import 'vant/es/tabs/style/index.mjs';
import 'vant/es/tab/style/index.mjs';
import 'vant/es/progress/style/index.mjs';
import 'vant/es/tabbar/style/index.mjs';
import 'vant/es/tabbar-item/style/index.mjs';
import 'vant/es/circle/style/index.mjs';
import 'vant/es/search/style/index.mjs';
import 'vant/es/field/style/index.mjs';
import 'vant/es/calendar/style/index.mjs';
import 'vant/es/stepper/style/index.mjs';
```

The bundler uses `bundle: true`, `format: 'iife'`, `globalName: 'WTUi'`,
`target: 'es2020'`, `platform: 'browser'`, `minify: true`, `treeShaking: true`,
and `legalComments: 'inline'`. It defines production `NODE_ENV` and disables Vue
Options API, production devtools, and hydration mismatch details. The banner
includes the packages' MIT licenses, and the footer is `window.WTUi=WTUi;`.
Output files are `vendor/wt-components.js` and `vendor/wt-components.css`.

After rebuilding the bundles, run the application's normal build.
`scripts/build.mjs` includes both vendor files in its asset hash, so a vendor
change updates the application asset version.

## Calendar integration

The installed Vant 4.10.2 supports `switchMode: 'month'` and `'year-month'`.
Use a switching mode for a multi-year range; the default `'none'` displays the
entire bounded range as a scrolling sequence of months. Supply explicit `minDate`
and `maxDate` for the application's allowed dates. With `'none'`, omitted bounds
default to today and six months later; switching modes have no implicit bounds.

`defaultDate` is a `Date`, `Date[]`, or `null`; a date outside the bounds is
clamped. Single-date selection emits `confirm(date)` rather than
`update:modelValue`. Popup visibility uses `show` and `update:show`; close the
popup explicitly in the confirm handler. When embedding the calendar in an
existing Popup, set `poppable: false` and give it a height.

Calendar compares local year/month/day values. For a stored `YYYY-MM-DD`, parse
the numeric parts with `new Date(year, month - 1, day)` and format the selected
date using `getFullYear()`, `getMonth()`, and `getDate()`. Do not convert a local
calendar date through `toISOString().slice(0, 10)`, which uses UTC.

## Stepper integration

Use `modelValue` plus `'onUpdate:modelValue'` in Vue render functions. The emitted
value can be a number or string; an empty string can occur while editing.
`change(value, { name })` is a separate notification, not the two-way binding.
Use `integer: true`, `step: 1`, and explicit `min`/`max` for integer goals, and
validate/coerce the final saved value. Defaults are `min: 1`, `step: 1`,
`max: Infinity`, and `integer: false`. Range correction happens when the input
loses focus; preserve a draft input value if saving only after confirmation.

Official component documentation:

- [Calendar](https://github.com/youzan/vant/blob/main/packages/vant/src/calendar/README.md)
- [Stepper](https://github.com/youzan/vant/blob/main/packages/vant/src/stepper/README.md)

The integration details above were also checked against the installed 4.10.2
implementation in `vendor/source/node_modules/vant/es/calendar/Calendar.mjs`
and `vendor/source/node_modules/vant/es/stepper/Stepper.mjs`.
